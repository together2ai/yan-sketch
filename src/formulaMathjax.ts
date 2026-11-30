/**
 * The heavy half of the formula engine: MathJax 4 typesets LaTeX as SVG
 * nodes, which are flattened here into the plain-data layout of `formula.ts`.
 * Reached only through the dynamic import in `formula.ts`, so MathJax and
 * its font end up in one lazily loaded chunk.
 */
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import type { LiteDocument } from '@mathjax/src/js/adaptors/lite/Document.js';
import type { LiteElement, LiteNode } from '@mathjax/src/js/adaptors/lite/Element.js';
import type { LiteText } from '@mathjax/src/js/adaptors/lite/Text.js';
import type { MmlNode } from '@mathjax/src/js/core/MmlTree/MmlNode.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import type { ColumnParser } from '@mathjax/src/js/input/tex/ColumnParser.js';
import { Configuration } from '@mathjax/src/js/input/tex/Configuration.js';
import type { HandlerType } from '@mathjax/src/js/input/tex/HandlerTypes.js';
import type { SubHandlers } from '@mathjax/src/js/input/tex/MapHandler.js';
import type { NodeFactory } from '@mathjax/src/js/input/tex/NodeFactory.js';
import NodeUtil from '@mathjax/src/js/input/tex/NodeUtil.js';
import ParseMethods from '@mathjax/src/js/input/tex/ParseMethods.js';
import type ParseOptions from '@mathjax/src/js/input/tex/ParseOptions.js';
import { ParseUtil } from '@mathjax/src/js/input/tex/ParseUtil.js';
import type { StackItem } from '@mathjax/src/js/input/tex/StackItem.js';
import { NoTags, TagsFactory } from '@mathjax/src/js/input/tex/Tags.js';
import TexError from '@mathjax/src/js/input/tex/TexError.js';
import { CommandMap, EnvironmentMap } from '@mathjax/src/js/input/tex/TokenMap.js';
import type { ParseMethod } from '@mathjax/src/js/input/tex/Types.js';
import { AmsMethods } from '@mathjax/src/js/input/tex/ams/AmsMethods.js';
import BaseMethods from '@mathjax/src/js/input/tex/base/BaseMethods.js';
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { MathJaxTexFont } from '@mathjax/mathjax-tex-font/js/svg.js';

// TeX packages. Importing a configuration registers it; `TEX_OPTIONS.packages`
// enables it. Left out on purpose: html, texhtml, action and unicode (links,
// ids, classes, inline styles, HTML, fonts by name), require and autoload
// (code loaded on demand), mhchem (its arrows need a font extension the TeX
// font lacks) and physics (it redefines standard commands such as \div).
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js';
import '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import '@mathjax/src/js/input/tex/color/ColorConfiguration.js';
import '@mathjax/src/js/input/tex/cancel/CancelConfiguration.js';
import '@mathjax/src/js/input/tex/braket/BraketConfiguration.js';
import '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js';
import '@mathjax/src/js/input/tex/textmacros/TextMacrosConfiguration.js';
import '@mathjax/src/js/input/tex/enclose/EncloseConfiguration.js';
import '@mathjax/src/js/input/tex/bbox/BboxConfiguration.js';
import '@mathjax/src/js/input/tex/upgreek/UpgreekConfiguration.js';
import '@mathjax/src/js/input/tex/gensymb/GensymbConfiguration.js';
import '@mathjax/src/js/input/tex/textcomp/TextcompConfiguration.js';
import '@mathjax/src/js/input/tex/centernot/CenternotConfiguration.js';
import '@mathjax/src/js/input/tex/extpfeil/ExtpfeilConfiguration.js';
import '@mathjax/src/js/input/tex/amscd/AmsCdConfiguration.js';
import '@mathjax/src/js/input/tex/configmacros/ConfigMacrosConfiguration.js';

import {
  NO_PAINT,
  OWN_PAINT,
  UNITS_PER_EM,
  cssColor,
  type FormulaLayout,
  type FormulaOp,
  type Matrix,
  type Paint,
  type PathOp,
  type TextExtent,
  type TextMeasurer,
  type TextStyle,
} from './formula';

export type TypesetResult = { ok: true; layout: FormulaLayout } | { ok: false; error: string };

export interface FormulaEngine {
  /**
   * Typesets `latex` in display style, or with `inline` in text style, as
   * math inside a line of text is set. Bad input comes back as an error,
   * never as an exception.
   */
  typeset(latex: string, inline?: boolean): TypesetResult;
}

// --------------------------------------------------------------------- limits

/**
 * Margin added around the box MathJax reports, in layout units. Ink sticks
 * out of that box: a little almost everywhere (accents, italics, radicals),
 * and as far as the author likes with `\\rlap`, `\\smash` or negative spaces.
 * A page shows the overflow, but a canvas box or an SVG viewport would cut
 * it off. The margin holds the everyday overflow, so that most boxes are
 * MathJax's plus a fixed rim; where ink reaches further the box grows to
 * keep `INK_MARGIN` around it.
 */
const PADDING = 0.125 * UNITS_PER_EM;
const INK_MARGIN = 0.03 * UNITS_PER_EM;
/**
 * How far system-font text is taken to reach above and below its baseline,
 * as fractions of the font size, when it cannot be measured.
 */
const TEXT_ASCENT = 0.84;
const TEXT_DESCENT = 0.2;
/** SVG's default miter limit: how far a sharp stroked corner may reach, in half stroke widths. */
const MITER_LIMIT = 4;

/** Most drawing operations a layout may hold; a 4000-character formula needs about 4000. */
const MAX_OPS = 10_000;
/**
 * Most characters of outline data and text a layout may draw, an outline
 * counted each time it is used: an SVG repeats it each time, so this is about
 * the length of the formula's SVG. 4000 letters need 3 to 5.2 million.
 */
const MAX_DRAWING_DATA = 6_000_000;
/**
 * Most the TeX parser may do, counted twice over: in the tokens it handles
 * (characters, commands, environments), and in the nodes plus text characters
 * it creates. Macros can expand a short source into millions of either, and
 * MathJax's own cap on expansions holds per brace group, so nesting
 * multiplies it. A 4000-character source that defines no macros stays below
 * 11000 tokens and 19000 nodes and characters.
 */
const MAX_PARSE_COST = 20_000;
/**
 * Deepest tree the parser may hand on. MathJax asks every level of a tree
 * about everything below it, at a cost that grows with the cube of the depth:
 * seconds at 1000 levels. Twenty nested fractions are 43 levels deep. A
 * switch like `\color` puts the rest of its group one level further down, so
 * that about 150 of them in a row are as deep as a tree may be.
 */
const MAX_DEPTH = 300;
/**
 * Most boxes the output may build. No more than two for each node the parser
 * may create is what trees take (an empty root takes two), except that
 * `\enclose{radical}` builds its content twice, so that every level of
 * nesting doubles them.
 */
const MAX_BOXES = 2 * MAX_PARSE_COST;
/** Largest box side in em. Rules out boxes blown up by absurd spaces and rules. */
const MAX_SIZE_EM = 10_000;
/**
 * Bounds for the two places where MathJax loops over a number taken from the
 * source before it creates a single node: `\begin{alignat}{n}` and the
 * column template `*{n}{...}`. With n = 99999999 either freezes the page.
 */
const MAX_ALIGNAT_PAIRS = 100;
const MAX_COLUMN_TEMPLATE = 20_000;

/** A formula this engine will not typeset. `message` is shown to the user. */
class FormulaRejected extends Error {}

const TOO_COMPLEX = '公式过于复杂';
const TOO_DEEP = '公式嵌套过深';
const TOO_LARGE = '公式尺寸过大';
const UNSUPPORTED = '不支持的公式排版';

/** What a formula may still spend on one kind of work. */
interface Budget {
  left: number;
}

/** Takes `cost` out of `budget`, and refuses the formula once it is overdrawn. */
function spend(budget: Budget, cost = 1): void {
  budget.left -= cost;
  if (budget.left < 0) throw new FormulaRejected(TOO_COMPLEX);
}

// ------------------------------------------------------------------ TeX input

/** Space between an equation or a row and its `\tag`: a `\qquad`. */
const TAG_GAP = '2em';

/**
 * Tags without a page. MathJax keeps track of `\tag` as LaTeX does: the tag
 * belongs to its equation or row wherever it stands in the source, and a
 * second one is an error. But it sets a tagged equation as a table as wide as
 * the page with the tag at the far end, and a formula here has no page. This
 * puts the tag after the equation instead; the tagged rows of an alignment
 * are dealt with by `inlineRowTags`.
 */
class InlineTags extends NoTags {
  override enTag = (node: MmlNode, tag: MmlNode): MmlNode => {
    const nodes = this.configuration.nodeFactory;
    const gap = nodes.create('node', 'mspace', [], { width: TAG_GAP });
    // The tag arrives as a table cell, whose content is the one row inside it.
    return nodes.create('node', 'inferredMrow', [node, gap, ...tag.childNodes[0].childNodes]);
  };
}

/** Name `InlineTags` goes by as the `tags` option. */
const TAGS = 'inkboard';

/**
 * Gives the tags of an alignment a column of their own, after the last one.
 * MathJax marks a tagged row as `mlabeledtr` with the tag as its first cell,
 * and sets a table that has such rows as wide as the page.
 */
function inlineRowTags({ data }: { data: ParseOptions }): void {
  const tables = new Set(data.getList('mlabeledtr').map((row) => row.parent));
  for (const table of tables) {
    const rows = [...table.childNodes];
    const cellsOf = (row: MmlNode): MmlNode[] => row.childNodes.slice(row.isKind('mlabeledtr') ? 1 : 0);
    const columns = rows.reduce((most, row) => Math.max(most, cellsOf(row).length), 0);
    for (const row of rows) {
      if (!row.isKind('mlabeledtr')) continue;
      const cells = cellsOf(row);
      while (cells.length < columns) cells.push(data.nodeFactory.create('node', 'mtd'));
      const plain = data.nodeFactory.create('node', 'mtr', [...cells, row.childNodes[0]]);
      NodeUtil.copyAttributes(row, plain);
      table.replaceChild(plain, row);
    }
    // One entry per column or gap; like MathML, the last entry given stands for the rest.
    const entries = (name: string, count: number): string[] => {
      const given = String(table.attributes.get(name)).trim().split(/\s+/);
      return Array.from({ length: count }, (_, i) => given[Math.min(i, given.length - 1)]);
    };
    NodeUtil.setAttribute(table, 'columnalign', [...entries('columnalign', columns), 'right'].join(' '));
    NodeUtil.setAttribute(table, 'columnwidth', [...entries('columnwidth', columns), 'auto'].join(' '));
    NodeUtil.setAttribute(table, 'columnspacing', [...entries('columnspacing', columns - 1), TAG_GAP].join(' '));
    NodeUtil.setAttribute(table, 'columnlines', [...entries('columnlines', columns - 1), 'none'].join(' '));
  }
}

/** Refuses a tree deeper than `MAX_DEPTH`. Walks it level by level, so that its depth costs no stack. */
function limitDepth({ data }: { data: ParseOptions }): void {
  let level: MmlNode[] = [data.root];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) throw new FormulaRejected(TOO_DEEP);
    level = level.flatMap((node) => (node.isToken ? [] : node.childNodes.filter(Boolean)));
  }
}

/** `\label`: nothing here can refer to it, and remembering it would turn a repeated label into an error. */
const ignoreLabel: ParseMethod = (parser, name) => {
  parser.GetArgument(name as string);
};

/** `\notag` asks for what is already the case; MathJax's version would create an empty tag. */
const ignore: ParseMethod = () => {};

/**
 * `\rule` in the colour of what surrounds it. MathJax paints a rule black
 * unless a `\color` is in force, where everything else takes the colour the
 * formula is painted in.
 */
const inOwnColor =
  (rule: ParseMethod): ParseMethod =>
  (parser, name, ...rest) => {
    const { env } = parser.stack;
    if (env.color) return rule(parser, name, ...rest);
    env.color = OWN_PAINT;
    try {
      return rule(parser, name, ...rest);
    } finally {
      delete env.color;
    }
  };

/** `alignat` and its variants, refused when they ask for an absurd number of columns. */
const boundedAlignAt: ParseMethod = (parser, begin, numbered, taggable) => {
  const start = parser.i;
  // The variants without numbering take an optional [alignment] first.
  if (!taggable) parser.GetBrackets('\\begin{alignedat}');
  const pairs = parser.GetArgument('\\begin{alignat}');
  parser.i = start;
  if (/^\d+$/.test(pairs) && Number(pairs) > MAX_ALIGNAT_PAIRS) throw new FormulaRejected(TOO_COMPLEX);
  return AmsMethods.AlignAt(parser, begin, numbered, taggable);
};

/** How `align` lays out its columns: right- and left-aligned in pairs, the pairs 2em apart. */
const ALIGN_COLUMNS = ['rl', 'bt', ParseUtil.cols(0, 2)] as const;

/**
 * `xalignat` and `xxalignat`. Like `flalign`, they spread their column pairs
 * over the width of the page. There is no page to fill here, so all three are
 * set like `align`.
 */
const spreadAlignAt: ParseMethod = (parser, begin, numbered, taggable) => {
  const name = `\\begin{${(begin as StackItem).getName()}}`;
  const pairs = parser.GetArgument(name);
  if (!/^\d+$/.test(pairs)) throw new TexError('PositiveIntegerArg', 'Argument to %1 must be a positive integer', name);
  if (Number(pairs) > MAX_ALIGNAT_PAIRS) throw new FormulaRejected(TOO_COMPLEX);
  return AmsMethods.EqnArray(parser, begin, numbered, taggable, ...ALIGN_COLUMNS);
};

new CommandMap('inkboard', {
  label: ignoreLabel,
  notag: ignore,
  nonumber: ignore,
  rule: inOwnColor(BaseMethods.rule),
  Rule: inOwnColor(BaseMethods.Rule),
});
new EnvironmentMap('inkboard-environments', ParseMethods.environment as ParseMethod, {
  alignat: [boundedAlignAt, null, true, true],
  'alignat*': [boundedAlignAt, null, false, true],
  alignedat: [boundedAlignAt, null, false, false],
  xalignat: [spreadAlignAt, null, true, true],
  'xalignat*': [spreadAlignAt, null, false, true],
  xxalignat: [spreadAlignAt, null, false, false],
  flalign: [AmsMethods.EqnArray, null, true, true, ...ALIGN_COLUMNS],
  'flalign*': [AmsMethods.EqnArray, null, false, true, ...ALIGN_COLUMNS],
});
// Priority 1 puts these ahead of the packages' own definitions. The depth check runs before any other filter.
Configuration.create('inkboard', {
  handler: { macro: ['inkboard'], environment: ['inkboard-environments'] },
  tags: { [TAGS]: InlineTags },
  postprocessors: [
    [limitDepth, -100],
    [inlineRowTags, -99],
  ],
  priority: 1,
});

/**
 * mathtools registers a tag class for every input jax under a new global
 * name, and the class holds on to its jax: with a jax per formula, every
 * formula ever typeset would stay in memory. MathJax cannot unregister a
 * name, so all of these names share one entry, which `createInput` empties
 * once the jax has taken its tags object from it.
 */
const JAX_TAGS = 'MathtoolsTags';
const sharedTagsName = (name: string): string => (name.startsWith(`${JAX_TAGS}-`) ? JAX_TAGS : name);
const { add: addTags, create: createTags } = TagsFactory;
TagsFactory.add = (name, tags) => addTags(sharedTagsName(name), tags);
TagsFactory.create = (name) => createTags(sharedTagsName(name));

const TEX_OPTIONS = {
  packages: [
    'base',
    'ams',
    'newcommand',
    'boldsymbol',
    'color',
    'cancel',
    'braket',
    'mathtools',
    'textmacros',
    'enclose',
    'bbox',
    'upgreek',
    'gensymb',
    'textcomp',
    'centernot',
    'extpfeil',
    'amscd',
    'configmacros',
    'inkboard',
  ],
  // \bm is not part of MathJax, but it is what most LaTeX sources use for bold symbols.
  macros: { bm: ['\\boldsymbol{#1}', 1] },
  // Only what `\tag` asks for; nothing is numbered by itself.
  tags: TAGS,
  // The default is the page width; `auto` sizes multline to its widest line.
  ams: { multlineWidth: 'auto' },
  // Instead of typesetting the message as a red box.
  formatError: (_jax: unknown, err: TexError): never => {
    throw err;
  },
};

/** Chinese wording of the errors people actually run into, by MathJax error id. The rest stay in English. */
const ERROR_TEXT: Record<string, [RegExp, string]> = {
  UndefinedControlSequence: [/^Undefined control sequence (.*)$/, '未定义的命令 $1'],
  UnknownEnv: [/^Unknown environment '(.*)'$/, '未知的环境 $1'],
  MissingCloseBrace: [/^.*$/, '缺少右花括号 }'],
  ExtraCloseMissingOpen: [/^.*$/, '多余的 } 或缺少 {'],
  ExtraOpenMissingClose: [/^.*$/, '多余的 { 或缺少 }'],
  MissingArgFor: [/^Missing argument for (.*)$/, '$1 缺少参数'],
  MissingScript: [/^.*$/, '上标或下标缺少内容'],
  DoubleExponent: [/^.*$/, '连续的上标，请用花括号分组'],
  DoubleExponentPrime: [/^.*$/, '撇号与上标相连，请用花括号分组'],
  DoubleSubscripts: [/^.*$/, '连续的下标，请用花括号分组'],
  Misplaced: [/^Misplaced (.*)$/, '$1 的位置不对'],
  ExtraLeftMissingRight: [/^.*$/, '多余的 \\left 或缺少 \\right'],
  MissingLeftExtraRight: [/^.*$/, '缺少 \\left 或多余的 \\right'],
  MissingOrUnrecognizedDelim: [/^Missing or unrecognized delimiter for (.*)$/, '$1 后面缺少定界符'],
  EnvBadEnd: [/^\\begin\{(.*)\} ended with \\end\{(.*)\}$/, '\\begin{$1} 与 \\end{$2} 不匹配'],
  EnvMissingEnd: [/^Missing \\end\{(.*)\}$/, '缺少 \\end{$1}'],
  MissingBeginExtraEnd: [/^.*$/, '缺少 \\begin 或多余的 \\end'],
  MissingDimOrUnits: [/^Missing dimension or its units for (.*)$/, '$1 缺少尺寸或单位'],
  MathNotTerminated: [/^.*$/, '文本中的数学模式没有结束'],
  MultipleCommand: [/^Multiple (.*)$/, '重复的 $1'],
  CommandNotAllowedInEnv: [/^(.*) not allowed in (.*) environment$/, '$2 环境里不能用 $1'],
  MaxMacroSub1: [/^[^]*$/, '宏展开次数过多（是否有递归定义？）'],
  MaxMacroSub2: [/^[^]*$/, '宏展开次数过多（是否有递归定义？）'],
  MaxBufferSize: [/^[^]*$/, '宏展开后过长（是否有递归定义？）'],
  MaxColumns: [/^.*$/, '列格式过长（是否有循环定义？）'],
};

/** Longest error message handed out. A message may quote a name from the source, of any length. */
const MAX_ERROR_LENGTH = 120;
/**
 * Characters a quoted name must not bring into the line the message is shown
 * in: controls, line separators, stray surrogates, and the marks that reorder
 * the text around them.
 */
const UNPRINTABLE = /[\p{Cc}\p{Cs}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

function errorText(err: unknown): string {
  // Deep nesting overflows the stack inside MathJax's recursive parser.
  if (err instanceof RangeError && /stack/i.test(err.message)) return TOO_DEEP;
  if (err instanceof FormulaRejected) return err.message;
  if (!(err instanceof TexError)) return '无法排版该公式';
  const text = ERROR_TEXT[err.id];
  const printable = err.message.replace(UNPRINTABLE, ' ');
  const message = [...(text ? printable.replace(text[0], text[1]) : printable)];
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH).join('')}…` : message.join('');
}

/** Where `setInTextStyle` runs among the filters of the parser: after this file's own, before MathJax's. */
const TEXT_STYLE_PRIORITY = -50;

/**
 * Sets the whole formula in text style: small fractions, limits beside
 * their operator. It is what `\textstyle` at the start of the source asks
 * for, done to the tree instead: written into the source, it would not
 * reach a fraction made with `\over`, which takes all that stands before it
 * for its numerator. Asking MathJax for inline math is not the same either:
 * that is laid out against the width of a page wherever it holds a `\\`.
 */
function setInTextStyle({ data }: { data: ParseOptions }): void {
  const row = data.root.childNodes[0];
  const styled = data.nodeFactory.create('node', 'mstyle', row.childNodes, { displaystyle: false, scriptlevel: 0 });
  row.setChildren([styled]);
}

/** Makes node creation in `factory` draw on `budget`: a text node costs its length, any other node 1. */
function meterNodes(factory: NodeFactory, budget: Budget): void {
  const create = factory.create.bind(factory);
  factory.create = (kind, ...rest) => {
    spend(budget, kind === 'text' && typeof rest[0] === 'string' ? rest[0].length : 1);
    return create(kind, ...rest);
  };
}

/** Makes every token the parser hands to one of `handlers` draw on `budget`. */
function meterTokens(handlers: SubHandlers, budget: Budget): void {
  for (const kind of handlers.keys()) {
    const handler = handlers.get(kind as HandlerType);
    const parse = handler.parse.bind(handler);
    handler.parse = (input) => {
      spend(budget);
      return parse(input);
    };
  }
}

/** Makes `*{n}{columns}` in a column template fail when the template would grow absurdly. */
function limitColumnRepeat(columns: ColumnParser): void {
  const repeat = columns.columnHandler['*'];
  columns.columnHandler['*'] = (state) => {
    const start = state.i;
    const count = columns.getBraces(state);
    const repeated = columns.getBraces(state);
    state.i = start;
    // MathJax builds an array of `count` entries even when there is nothing to repeat.
    const length = Number(count) * Math.max(repeated.length, 1) + state.template.length;
    if (/^\d+$/.test(count) && length > MAX_COLUMN_TEMPLATE) throw new FormulaRejected(TOO_COMPLEX);
    repeat(state);
  };
}

/**
 * A TeX parser for one formula. Macros, colours, tags and package options
 * defined by a formula live in the parser, so a new one per formula is what
 * keeps formulas from affecting each other.
 */
function createInput(inline: boolean): TeX<LiteElement, LiteText, LiteDocument> {
  const input = new TeX<LiteElement, LiteText, LiteDocument>(TEX_OPTIONS);
  // Ahead of MathJax's own filters (from -6 on), which work out what style every node is set in.
  if (inline) input.postFilters.add((filter) => setInTextStyle(filter as { data: ParseOptions }), TEXT_STYLE_PRIORITY);
  // The jax has its tags object now; what made it must not stay behind (see `JAX_TAGS`).
  TagsFactory.add(JAX_TAGS, NoTags);
  const tokens = { left: MAX_PARSE_COST };
  const nodes = { left: MAX_PARSE_COST };
  // Text mode (\text{...}) parses with options of its own.
  const textMode = input.parseOptions.packageData.get('textmacros') as { parseOptions: ParseOptions } | undefined;
  for (const options of textMode ? [input.parseOptions, textMode.parseOptions] : [input.parseOptions]) {
    meterTokens(options.handlers, tokens);
    meterNodes(options.nodeFactory, nodes);
  }
  limitColumnRepeat(input.parseOptions.columnParser);
  return input;
}

// ----------------------------------------------------------------- SVG output

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

type Output = SVG<LiteElement, LiteText, LiteDocument>;

function attribute(node: LiteElement, name: string): string | undefined {
  const value: unknown = adaptor.getAttribute(node, name);
  return value == null ? undefined : String(value);
}

/** Which of our font stacks stands in for the font MathJax asks for. */
function textStyle(node: LiteElement): TextStyle {
  const family = attribute(node, 'font-family') ?? '';
  return {
    family: family.includes('monospace') ? 'mono' : family.includes('sans-serif') ? 'sans' : 'serif',
    bold: attribute(node, 'font-weight') === 'bold',
    italic: attribute(node, 'font-style') === 'italic',
  };
}

/** Whether text that measures as `extent` puts anything on the page. */
function hasInk(extent: TextExtent): boolean {
  return extent.left < extent.right && extent.top < extent.bottom;
}

/**
 * The output side for one formula. MathJax keeps what it learns from a
 * formula on its output object (the line width set by `\hsize`, the
 * measurements of every text it met), so each formula gets its own; only the
 * font is shared. MathJax guesses the width of text it has no glyphs for
 * (1em per CJK character, 0.6em otherwise); with `measureText` it lays the
 * text out at its real width instead, and gives text that is not there at
 * all, like a direction mark, no room in any direction.
 */
function createOutput(font: MathJaxTexFont, measureText: TextMeasurer | undefined): Output {
  const output: Output = new SVG({ fontCache: 'none', fontData: font });
  const boxes = { left: MAX_BOXES };
  const wrap = output.factory.wrap.bind(output.factory);
  output.factory.wrap = (...args) => {
    spend(boxes);
    return wrap(...args);
  };
  if (measureText) {
    const estimate = output.measureTextNode.bind(output);
    output.measureTextNode = (node) => {
      const box = estimate(node);
      const extent = measureText(adaptor.textContent(node), textStyle(node));
      if (!extent) return box;
      return extent.width > 0 || hasInk(extent) ? { ...box, w: extent.width } : { ...box, w: 0, h: 0, d: 0 };
    };
  }
  return output;
}

// -------------------------------------------------------------------- flatten

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** The transform that applies `n` first, then `m`. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function numbers(list: string): number[] {
  const values = list.split(/[\s,]+/).filter(Boolean).map(Number);
  if (!values.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);
  return values;
}

/** A numeric attribute; lengths are in user units whatever unit they name. */
function numberAttr(node: LiteElement, name: string, fallback = 0): number {
  const value = attribute(node, name);
  if (value === undefined) return fallback;
  const number = parseFloat(value);
  if (!Number.isFinite(number)) throw new FormulaRejected(UNSUPPORTED);
  return number;
}

/** Matrix of an SVG `transform` attribute, for the functions MathJax writes. */
function parseTransform(value: string): Matrix {
  let matrix = IDENTITY;
  for (const [, name, list] of value.matchAll(/([a-z]+)\s*\(([^)]*)\)/gi)) {
    const args = numbers(list);
    if (name === 'translate' && args.length >= 1) {
      matrix = multiply(matrix, [1, 0, 0, 1, args[0], args[1] ?? 0]);
    } else if (name === 'scale' && args.length >= 1) {
      matrix = multiply(matrix, [args[0], 0, 0, args[1] ?? args[0], 0, 0]);
    } else if (name === 'matrix' && args.length === 6) {
      matrix = multiply(matrix, args as unknown as Matrix);
    } else if (name === 'rotate' && (args.length === 1 || args.length === 3)) {
      const angle = (args[0] * Math.PI) / 180;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const [cx, cy] = [args[1] ?? 0, args[2] ?? 0];
      matrix = multiply(matrix, [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy]);
    } else {
      throw new FormulaRejected(UNSUPPORTED);
    }
  }
  return matrix;
}

/** Number as written into path data: three decimals are a millionth of an em. */
function n(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** The path SVG defines as equivalent to a `<rect>`, so dashes start where they would on the rect. */
function rectPath(x: number, y: number, w: number, h: number, rx: number, ry: number): string {
  if (!(rx > 0 && ry > 0)) return `M${n(x)} ${n(y)}H${n(x + w)}V${n(y + h)}H${n(x)}Z`;
  const arc = `A${n(rx)} ${n(ry)} 0 0 1 `;
  return (
    `M${n(x + rx)} ${n(y)}H${n(x + w - rx)}${arc}${n(x + w)} ${n(y + ry)}` +
    `V${n(y + h - ry)}${arc}${n(x + w - rx)} ${n(y + h)}` +
    `H${n(x + rx)}${arc}${n(x)} ${n(y + h - ry)}` +
    `V${n(y + ry)}${arc}${n(x + rx)} ${n(y)}Z`
  );
}

/** The path SVG defines as equivalent to an `<ellipse>`. */
function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  const arc = `A${n(rx)} ${n(ry)} 0 0 1 `;
  return (
    `M${n(cx + rx)} ${n(cy)}${arc}${n(cx)} ${n(cy + ry)}${arc}${n(cx - rx)} ${n(cy)}` +
    `${arc}${n(cx)} ${n(cy - ry)}${arc}${n(cx + rx)} ${n(cy)}Z`
  );
}

function polygonPath(points: readonly number[]): string {
  let data = '';
  for (let i = 0; i + 1 < points.length; i += 2) data += `${i ? 'L' : 'M'}${n(points[i])} ${n(points[i + 1])}`;
  return data && `${data}Z`;
}

/** What an element inherits from its ancestors: the SVG presentation state MathJax's output relies on. */
interface Style {
  matrix: Matrix;
  /** What `currentColor` stands for here. */
  color: Paint;
  /** `OWN_PAINT` stands for `currentColor`, resolved against `color` where the element is drawn. */
  fill: Paint;
  stroke: Paint;
  strokeWidth: number;
  lineCap: PathOp['lineCap'];
  lineJoin: PathOp['lineJoin'];
  dash: readonly number[] | null;
}

/** SVG's initial values, which hold at the root. */
const INITIAL_STYLE: Style = {
  matrix: IDENTITY,
  color: OWN_PAINT,
  fill: '#000000',
  stroke: NO_PAINT,
  strokeWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  dash: null,
};

/**
 * A `fill` or `stroke` value. Anything that is not a paint is ignored, as a
 * browser would: what a misspelt `\color` covers keeps the colour around it.
 */
function paint(value: string | undefined, inherited: Paint): Paint {
  if (value === undefined) return inherited;
  if (/^\s*none\s*$/i.test(value)) return NO_PAINT;
  if (/^\s*currentcolor\s*$/i.test(value)) return OWN_PAINT;
  return cssColor(value) ?? inherited;
}

/** A CSS `color` value, which is what `currentColor` stands for below the element. */
function colorOf(value: string | undefined, inherited: Paint): Paint {
  return (value === undefined ? null : cssColor(value)) ?? inherited;
}

/** A `stroke-width` value. Anything but a positive length means no stroke. */
function strokeWidthOf(value: string | undefined, inherited: number): number {
  if (value === undefined) return inherited;
  const width = parseFloat(value);
  return width > 0 && width < Infinity ? width : 0;
}

function dashes(value: string | undefined, inherited: Style['dash']): Style['dash'] {
  if (value === undefined) return inherited;
  const pattern = value.split(/[\s,]+/).map(parseFloat);
  const valid = pattern.every((length) => length >= 0 && length < Infinity) && pattern.some((length) => length > 0);
  return valid ? pattern : null;
}

/** Declarations of a `style` attribute. MathJax passes user CSS through; only what it uses itself is read. */
function inlineStyle(node: LiteElement): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const declaration of (attribute(node, 'style') ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon <= 0) continue;
    declarations.set(declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim());
  }
  return declarations;
}

function styleOf(node: LiteElement, parent: Style): Style {
  const css = inlineStyle(node);
  const transform = attribute(node, 'transform');
  const cap = attribute(node, 'stroke-linecap');
  const join = attribute(node, 'stroke-linejoin');
  return {
    matrix: transform ? multiply(parent.matrix, parseTransform(transform)) : parent.matrix,
    color: colorOf(css.get('color'), parent.color),
    fill: paint(attribute(node, 'fill'), parent.fill),
    stroke: paint(attribute(node, 'stroke'), parent.stroke),
    strokeWidth: strokeWidthOf(css.get('stroke-width') ?? attribute(node, 'stroke-width'), parent.strokeWidth),
    lineCap: cap === 'round' || cap === 'square' || cap === 'butt' ? cap : parent.lineCap,
    // MathJax also writes `mitre`, which SVG reads as the default.
    lineJoin: join === 'round' ? 'round' : join === undefined ? parent.lineJoin : 'miter',
    dash: dashes(attribute(node, 'stroke-dasharray'), parent.dash),
  };
}

/** Stroke width MathJax's page stylesheet gives table rules and frames, whatever their attributes say. */
const RULE_WIDTH = 70;

/** The rules of MathJax's page stylesheet that change the picture, applied to one element. */
function withStylesheet(node: LiteElement, kind: string, style: Style, glyphStroke: number): Style {
  if (kind === 'path' && adaptor.hasAttribute(node, 'data-c')) return { ...style, strokeWidth: glyphStroke };
  const isRule =
    (kind === 'line' && adaptor.hasAttribute(node, 'data-line')) ||
    (kind === 'rect' && adaptor.hasAttribute(node, 'data-frame'));
  if (!isRule) return style;
  const ruled: Style = { ...style, fill: NO_PAINT, strokeWidth: RULE_WIDTH };
  if (adaptor.hasClass(node, 'mjx-dashed')) return { ...ruled, dash: [2 * RULE_WIDTH, 2 * RULE_WIDTH] };
  if (adaptor.hasClass(node, 'mjx-dotted')) return { ...ruled, dash: [0, 2 * RULE_WIDTH], lineCap: 'round' };
  return ruled;
}

// ----------------------------------------------------------------- ink bounds

/** `[minX, minY, maxX, maxY]`; empty when a minimum exceeds its maximum. */
type Box = readonly [number, number, number, number];
type Point = readonly [number, number];

const EMPTY_BOX: Box = [Infinity, Infinity, -Infinity, -Infinity];

function isEmpty(box: Box): boolean {
  return !(box[0] <= box[2] && box[1] <= box[3]);
}

function union(a: Box, b: Box): Box {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function intersect(a: Box, b: Box): Box {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

/** Bounds of `box` after `m`: exact unless `m` rotates, and never too small. */
function transformBox(m: Matrix, box: Box): Box {
  const [x1, y1, x2, y2] = box;
  const corners = [apply(m, x1, y1), apply(m, x2, y1), apply(m, x1, y2), apply(m, x2, y2)];
  const xs = corners.map((corner) => corner[0]);
  const ys = corners.map((corner) => corner[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Parameters in (0, 1) at which one coordinate of a cubic Bezier turns around. */
function cubicTurns(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  if (Math.abs(a) < 1e-12) return Math.abs(b) < 1e-12 ? [] : [-c / b].filter((t) => t > 0 && t < 1);
  const root = Math.sqrt(Math.max(b * b - 4 * a * c, 0));
  return [(-b + root) / (2 * a), (-b - root) / (2 * a)].filter((t) => t > 0 && t < 1);
}

/** Bounds of a cubic Bezier curve. */
function cubicBox(p0: Point, p1: Point, p2: Point, p3: Point): Box {
  const at = (t: number, axis: 0 | 1): number => {
    const u = 1 - t;
    return u * u * u * p0[axis] + 3 * u * u * t * p1[axis] + 3 * u * t * t * p2[axis] + t * t * t * p3[axis];
  };
  const xs = [p0[0], p3[0], ...cubicTurns(p0[0], p1[0], p2[0], p3[0]).map((t) => at(t, 0))];
  const ys = [p0[1], p3[1], ...cubicTurns(p0[1], p1[1], p2[1], p3[1]).map((t) => at(t, 1))];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * An SVG elliptical arc as cubic Bezier curves `[control, control, end]` of
 * at most a quarter turn each (the conversion of the SVG specification).
 */
function arcToCubics(
  from: Point,
  rx: number,
  ry: number,
  degrees: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): Point[][] {
  if (rx === 0 || ry === 0 || (from[0] === to[0] && from[1] === to[1])) return [[from, to, to]];
  const phi = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const [hx, hy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x1, y1] = [cos * hx + sin * hy, -sin * hx + cos * hy];
  // Radii too small to span the end points grow until they do.
  const grow = Math.max(Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)), 1);
  const [a, b] = [Math.abs(rx) * grow, Math.abs(ry) * grow];
  const rest = Math.max(a * a * b * b - a * a * y1 * y1 - b * b * x1 * x1, 0);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(rest / (a * a * y1 * y1 + b * b * x1 * x1));
  const [cx1, cy1] = [(factor * a * y1) / b, (-factor * b * x1) / a];
  const [cx, cy] = [cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2, sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2];
  const start = Math.atan2((y1 - cy1) / b, (x1 - cx1) / a);
  let turn = Math.atan2((-y1 - cy1) / b, (-x1 - cx1) / a) - start;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;

  const pieces = Math.max(Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9), 1);
  const step = turn / pieces;
  const handle = (4 / 3) * Math.tan(step / 4);
  const onEllipse = (x: number, y: number): Point => [cx + a * x * cos - b * y * sin, cy + a * x * sin + b * y * cos];
  const cubics: Point[][] = [];
  for (let i = 0; i < pieces; i++) {
    const [t1, t2] = [start + i * step, start + (i + 1) * step];
    cubics.push([
      onEllipse(Math.cos(t1) - handle * Math.sin(t1), Math.sin(t1) + handle * Math.cos(t1)),
      onEllipse(Math.cos(t2) + handle * Math.sin(t2), Math.sin(t2) - handle * Math.cos(t2)),
      i === pieces - 1 ? to : onEllipse(Math.cos(t2), Math.sin(t2)),
    ]);
  }
  return cubics;
}

const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9eE\s,.+-]*$/;
const PATH_TOKEN = /[a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
/** How many numbers each path command takes. */
const PATH_ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** The control point a following S or T command mirrors, and the kind of curve it belongs to. */
interface Mirror {
  point: Point;
  of: 'C' | 'Q';
}

/** Bounds of the outline that SVG path data describes, in the data's own coordinates. */
function measurePath(data: string): Box {
  const tokens = data.match(PATH_TOKEN) ?? [];
  let box = EMPTY_BOX;
  let current: Point = [0, 0];
  let start: Point = current;
  let mirror: Mirror | null = null;
  let command = '';
  const curve = (c1: Point, c2: Point, end: Point): void => {
    box = union(box, cubicBox(current, c1, c2, end));
    current = end;
  };
  const mirrored = (of: 'C' | 'Q'): Point =>
    mirror?.of === of ? [2 * current[0] - mirror.point[0], 2 * current[1] - mirror.point[1]] : current;

  for (let at = 0; at < tokens.length; ) {
    const named = /[a-z]/i.test(tokens[at]);
    // Numbers after a complete command repeat it; after a move they draw lines.
    if (named) command = tokens[at++];
    else if (command === 'M' || command === 'm') command = command === 'M' ? 'L' : 'l';
    const kind = command.toUpperCase();
    const arity = PATH_ARITY[kind];
    const args = tokens.slice(at, at + arity).map(Number);
    at += arity;
    const complete = arity !== undefined && args.length === arity && args.every(Number.isFinite);
    if (!complete || (!named && arity === 0)) throw new FormulaRejected(UNSUPPORTED);
    const relative = command !== kind;
    const [ox, oy] = relative ? current : [0, 0];
    const point = (i: number): Point => [ox + args[i], oy + args[i + 1]];
    let nextMirror: Mirror | null = null;
    if (kind === 'M') {
      current = start = point(0);
    } else if (kind === 'C' || kind === 'S') {
      const c1 = kind === 'C' ? point(0) : mirrored('C');
      const c2 = point(arity - 4);
      nextMirror = { point: c2, of: 'C' };
      curve(c1, c2, point(arity - 2));
    } else if (kind === 'Q' || kind === 'T') {
      const q = kind === 'Q' ? point(0) : mirrored('Q');
      const end = point(arity - 2);
      nextMirror = { point: q, of: 'Q' };
      // The same curve written as a cubic.
      const towards = ([x, y]: Point): Point => [x + (2 * (q[0] - x)) / 3, y + (2 * (q[1] - y)) / 3];
      curve(towards(current), towards(end), end);
    } else if (kind === 'A') {
      const [rx, ry, degrees, large, sweep] = args;
      for (const [c1, c2, end] of arcToCubics(current, rx, ry, degrees, large !== 0, sweep !== 0, point(5))) {
        curve(c1, c2, end);
      }
    } else {
      // Straight segments: L, H, V and the closing Z.
      const end: Point =
        kind === 'L'
          ? point(0)
          : kind === 'H'
            ? [ox + args[0], current[1]]
            : kind === 'V'
              ? [current[0], oy + args[0]]
              : start;
      curve(current, end, end);
    }
    mirror = nextMirror;
  }
  return box;
}

/** Glyph outlines recur in every formula, so their bounds are kept. Other paths are mostly one-offs. */
const pathBoxes = new Map<string, Box>();
const PATH_BOX_LIMIT = 4000;

function pathBox(data: string): Box {
  let box = pathBoxes.get(data);
  if (!box) {
    box = measurePath(data);
    if (pathBoxes.size >= PATH_BOX_LIMIT) pathBoxes.clear();
    pathBoxes.set(data, box);
  }
  return box;
}

// --------------------------------------------------------------- display list

/** Characters XML cannot carry, which may arrive in pasted LaTeX. */
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

/** Collects the display list of one formula, and the bounds of the ink it puts down. */
class DisplayList {
  readonly paths: string[] = [];
  readonly ops: FormulaOp[] = [];
  /** Bounds of everything drawn so far that no viewport cuts off; empty while nothing is drawn. */
  ink: Box = EMPTY_BOX;
  private readonly data = { left: MAX_DRAWING_DATA };
  private readonly pathIndex = new Map<string, number>();
  /** The region each open viewport leaves visible, innermost last. */
  private readonly clips: Box[] = [];
  /** Width of the stroke MathJax's stylesheet puts around glyphs to darken them. */
  private readonly glyphStroke: number;

  constructor(
    private readonly output: Output,
    private readonly measureText: TextMeasurer | undefined,
  ) {
    this.glyphStroke = Number(output.options.blacker) || 0;
  }

  private push(op: FormulaOp): void {
    if (this.ops.length >= MAX_OPS) throw new FormulaRejected(TOO_COMPLEX);
    this.ops.push(op);
  }

  /** `OWN_PAINT` as an inherited value means `currentColor`; this is where it gets its colour. */
  private static resolve(value: Paint, style: Style): Paint {
    return value === OWN_PAINT ? style.color : value;
  }

  private cover(box: Box): void {
    const clip = this.clips.at(-1);
    const visible = clip ? intersect(box, clip) : box;
    if (!isEmpty(visible)) this.ink = union(this.ink, visible);
  }

  /**
   * `reach` is how far the stroke extends beyond the outline, in half stroke
   * widths: 1 along smooth and square-cornered outlines, more at sharp corners.
   */
  private addPath(data: string, style: Style, reach: number): void {
    const fill = DisplayList.resolve(style.fill, style);
    const stroke = style.strokeWidth > 0 ? DisplayList.resolve(style.stroke, style) : NO_PAINT;
    if (!data || (fill === NO_PAINT && stroke === NO_PAINT)) return;
    if (!PATH_DATA.test(data) || !style.matrix.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);
    const outline = pathBox(data);
    if (isEmpty(outline)) return;
    const spread = stroke === NO_PAINT ? 0 : (style.strokeWidth / 2) * reach;
    const [x1, y1, x2, y2] = outline;
    this.cover(transformBox(style.matrix, [x1 - spread, y1 - spread, x2 + spread, y2 + spread]));
    spend(this.data, data.length);
    let path = this.pathIndex.get(data);
    if (path === undefined) {
      path = this.paths.push(data) - 1;
      this.pathIndex.set(data, path);
    }
    this.push({
      kind: 'path',
      path,
      matrix: style.matrix,
      fill,
      stroke,
      strokeWidth: stroke === NO_PAINT ? 0 : style.strokeWidth,
      lineCap: style.lineCap,
      lineJoin: style.lineJoin,
      dash: style.dash,
    });
  }

  private addText(node: LiteElement, style: Style): void {
    const raw = adaptor.textContent(node);
    const text = raw.replace(NOT_XML, '\uFFFD');
    const size = numberAttr(node, 'font-size');
    const fill = DisplayList.resolve(style.fill, style);
    if (!text.trim() || !(size > 0) || fill === NO_PAINT) return;
    // The width MathJax reserved: the same cached measurement it laid the text out with.
    const width = this.output.measureTextNodeWithCache(node, raw, attribute(node, 'data-variant') ?? '').w * size;
    if (!(width >= 0) || !style.matrix.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);
    const font = textStyle(node);
    const extent = this.measureText?.(text, font);
    // Text that takes no room is a mark set over its neighbour if it has ink, and nothing to draw otherwise.
    if (width === 0 && !(extent && hasInk(extent))) return;
    // The painter stretches a run to its width, and its ink with it.
    const stretch = extent && extent.width > 0 ? width / (extent.width * size) : 1;
    const ink: Box = extent
      ? [extent.left * size * stretch, extent.top * size, extent.right * size * stretch, extent.bottom * size]
      : [0, -TEXT_ASCENT * size, width, TEXT_DESCENT * size];
    this.cover(transformBox(style.matrix, ink));
    spend(this.data, text.length);
    this.push({ kind: 'text', text, matrix: style.matrix, fill, size, width, ...font });
  }

  /**
   * A nested `<svg>`: MathJax stretches a delimiter by scaling one glyph
   * inside a viewport that cuts off its ends.
   */
  private addViewport(node: LiteElement, style: Style): void {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((name) => numberAttr(node, name));
    const view = numbers(attribute(node, 'viewBox') ?? '');
    // Viewports without a size of their own belong to MathJax's page-width layouts.
    if (view.length !== 4 || adaptor.hasAttribute(node, 'preserveAspectRatio')) throw new FormulaRejected(UNSUPPORTED);
    const [viewX, viewY, viewWidth, viewHeight] = view;
    if (!(w > 0 && h > 0 && viewWidth > 0 && viewHeight > 0)) return;
    const m = style.matrix;
    if (m[1] !== 0 || m[2] !== 0 || !m.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);

    const region = transformBox(m, [x, y, x + w, y + h]);
    if (!region.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);
    const outer = this.clips.at(-1);
    this.clips.push(outer ? intersect(region, outer) : region);
    const [left, top, right, bottom] = region;
    this.push({ kind: 'clip', x: left, y: top, width: right - left, height: bottom - top });
    // The view box is fitted into the viewport and centred, SVG's default.
    const fit = Math.min(w / viewWidth, h / viewHeight);
    const dx = x + (w - viewWidth * fit) / 2 - viewX * fit;
    const dy = y + (h - viewHeight * fit) / 2 - viewY * fit;
    this.addChildren(node, { ...style, matrix: multiply(m, [fit, 0, 0, fit, dx, dy]) });
    this.push({ kind: 'unclip' });
    this.clips.pop();
  }

  addChildren(node: LiteElement, style: Style): void {
    for (const child of adaptor.childNodes(node)) this.add(child, style);
  }

  private add(node: LiteNode, parent: Style): void {
    const kind = adaptor.kind(node);
    if (kind === '#text' || kind === '#comment' || kind === 'title' || kind === 'desc') return;
    const element = node as LiteElement;
    const style = withStylesheet(element, kind, styleOf(element, parent), this.glyphStroke);
    const number = (name: string): number => numberAttr(element, name);
    switch (kind) {
      case 'g':
      case 'a':
        return this.addChildren(element, style);
      case 'svg':
        return this.addViewport(element, style);
      case 'path':
        return this.addPath(attribute(element, 'd') ?? '', style, style.lineJoin === 'round' ? 1 : MITER_LIMIT);
      case 'rect': {
        const [w, h] = [number('width'), number('height')];
        if (!(w > 0 && h > 0)) return;
        // A radius left out takes the value given for the other; only then is each limited to half its side.
        const rx = numberAttr(element, 'rx', numberAttr(element, 'ry'));
        const ry = numberAttr(element, 'ry', rx);
        return this.addPath(rectPath(number('x'), number('y'), w, h, Math.min(rx, w / 2), Math.min(ry, h / 2)), style, 1);
      }
      case 'ellipse': {
        const [rx, ry] = [number('rx'), number('ry')];
        if (!(rx > 0 && ry > 0)) return;
        return this.addPath(ellipsePath(number('cx'), number('cy'), rx, ry), style, 1);
      }
      case 'line':
        return this.addPath(
          `M${n(number('x1'))} ${n(number('y1'))}L${n(number('x2'))} ${n(number('y2'))}`,
          { ...style, fill: NO_PAINT },
          style.lineCap === 'butt' ? 1 : Math.SQRT2,
        );
      case 'polygon':
        return this.addPath(polygonPath(numbers(attribute(element, 'points') ?? '')), style, MITER_LIMIT);
      case 'text':
        return this.addText(element, style);
      default:
        // Images, embedded HTML and the like: nothing the enabled TeX packages produce.
        throw new FormulaRejected(UNSUPPORTED);
    }
  }
}

/** `op` moved by (dx, dy). */
function shifted(op: FormulaOp, dx: number, dy: number): FormulaOp {
  if (op.kind === 'unclip') return op;
  if (op.kind === 'clip') return { ...op, x: op.x + dx, y: op.y + dy };
  const [a, b, c, d, e, f] = op.matrix;
  return { ...op, matrix: [a, b, c, d, e + dx, f + dy] };
}

/** Turns MathJax's `<mjx-container><svg>...` into a layout. */
function buildLayout(container: LiteElement, output: Output, measureText: TextMeasurer | undefined): FormulaLayout {
  const roots = adaptor.childNodes(container).filter((child) => adaptor.kind(child) === 'svg');
  const root = roots[0] as LiteElement | undefined;
  const viewBox = numbers((root && attribute(root, 'viewBox')) ?? '');
  // A root without a view box or with a percentage width is laid out against the page.
  if (!root || roots.length !== 1 || viewBox.length !== 4 || attribute(root, 'width')?.includes('%')) {
    throw new FormulaRejected(UNSUPPORTED);
  }
  // MathJax's units are layout units: 1000 per em, y down, baseline at y = 0.
  const [x, y, width, height] = viewBox;
  if (!(width > 0 && height > 0)) throw new FormulaRejected(UNSUPPORTED);

  const list = new DisplayList(output, measureText);
  list.addChildren(root, { ...INITIAL_STYLE, matrix: [1, 0, 0, 1, PADDING - x, PADDING - y] });

  // MathJax's box with its margin, grown wherever ink comes closer to an edge than INK_MARGIN.
  const { ink } = list;
  const padded: Box = [0, 0, width + 2 * PADDING, height + 2 * PADDING];
  const box = isEmpty(ink)
    ? padded
    : union(padded, [ink[0] - INK_MARGIN, ink[1] - INK_MARGIN, ink[2] + INK_MARGIN, ink[3] + INK_MARGIN]);
  const [left, top] = [box[0], box[1]];
  if (!box.every(Number.isFinite)) throw new FormulaRejected(UNSUPPORTED);
  if (Math.max(box[2] - left, box[3] - top) > MAX_SIZE_EM * UNITS_PER_EM) throw new FormulaRejected(TOO_LARGE);
  return {
    width: (box[2] - left) / UNITS_PER_EM,
    height: (box[3] - top) / UNITS_PER_EM,
    baseline: (PADDING - y - top) / UNITS_PER_EM,
    paths: list.paths,
    ops: left === 0 && top === 0 ? list.ops : list.ops.map((op) => shifted(op, -left, -top)),
  };
}

// --------------------------------------------------------------------- engine

/** Font size MathJax is told the page has. Only its ratio to the ex height below matters. */
const EM = 16;

/**
 * Creates the engine. `measureText` gives the real width of text set in
 * system fonts; without it such text is laid out at an estimated width.
 */
export function createFormulaEngine(measureText?: TextMeasurer): FormulaEngine {
  const font = new MathJaxTexFont();
  // This em/ex pair makes fallback text exactly 1em tall instead of 1em rescaled by a guessed x-height.
  const metrics = { display: true, em: EM, ex: EM * font.params.x_height };

  function typeset(latex: string, inline = false): TypesetResult {
    try {
      const output = createOutput(font, measureText);
      const document = mathjax.document('', { InputJax: createInput(inline), OutputJax: output });
      const container = document.convert(latex, metrics) as LiteElement;
      return { ok: true, layout: buildLayout(container, output, measureText) };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }

  return { typeset };
}
