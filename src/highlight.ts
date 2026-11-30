/**
 * Syntax highlighting for code blocks: source code in, coloured tokens out,
 * one list per line, ready to be painted on a canvas.
 *
 * Every language is read by hand, in one pass from the first character to the
 * last, so the time taken grows with the length of the code and with nothing
 * else. Nothing here touches the DOM and nothing throws: code that makes no
 * sense in its language simply comes out plain.
 */

export type TokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'type'
  | 'function'
  | 'constant'
  | 'operator'
  | 'punctuation'
  | 'meta'
  | 'tag'
  | 'attribute'
  | 'property'
  | 'variable'
  | 'inserted'
  | 'deleted'
  | 'heading';

export interface CodeToken {
  kind: TokenKind;
  text: string;
}

/**
 * Reports that the code from the end of the previous token up to `end` is of
 * `kind`. Tokens follow each other without a gap, so plain text between two
 * of them is reported too; only what follows the last token may be left out.
 */
type Emit = (kind: TokenKind, end: number) => void;

/** Reads `code` from its start to its end and reports the tokens it finds, in order. */
type Lexer = (code: string, emit: Emit) => void;

// ----------------------------------------------------------------- characters

// `code[at]` is undefined past the end, and every test here is false for it.

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isLetter(char: string): boolean {
  return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z');
}

/** What a name may start with: a letter, an underscore, or anything beyond ASCII. */
function isWordStart(char: string): boolean {
  return isLetter(char) || char === '_' || char > '\x7f';
}

function isWordChar(char: string): boolean {
  return isWordStart(char) || isDigit(char);
}

function isBlank(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v';
}

/** Whether `char` is one of `chars`. False for the empty string and past the end of the code. */
function among(char: string, chars: string): boolean {
  return char !== undefined && char !== '' && chars.includes(char);
}

/** `MAX_SIZE`, `__FILE__`: capitals, digits and underscores only, with at least two capitals. */
function isAllCaps(word: string): boolean {
  let capitals = 0;
  for (let at = 0; at < word.length; at++) {
    const char = word[at];
    if (char >= 'A' && char <= 'Z') capitals++;
    else if (!isDigit(char) && char !== '_') return false;
  }
  return capitals >= 2;
}

function isCapitalised(word: string): boolean {
  return word[0] >= 'A' && word[0] <= 'Z';
}

function words(list: string): ReadonlySet<string> {
  return new Set(list.trim().split(/\s+/));
}

// ------------------------------------------------------------------- scanning

/** The end of the line `at` is on: the index of its newline, or the length of the code. */
function lineEnd(code: string, at: number): number {
  const end = code.indexOf('\n', at);
  return end < 0 ? code.length : end;
}

/** Past the spaces and tabs that start at `at`. */
function spacesEnd(code: string, at: number): number {
  let end = at;
  while (code[end] === ' ' || code[end] === '\t') end++;
  return end;
}

/** Past the name that starts at `at`. */
function wordEnd(code: string, at: number): number {
  let end = at;
  while (isWordChar(code[end])) end++;
  return end;
}

/** Past the dotted name that starts at `at`: `app.route`. */
function dottedNameEnd(code: string, at: number): number {
  let end = wordEnd(code, at);
  while (code[end] === '.' && isWordStart(code[end + 1])) end = wordEnd(code, end + 1);
  return end;
}

/** Past the first `close` at or after `from`, or the end of the code if there is none. */
function closedBy(code: string, from: number, close: string): number {
  const end = code.indexOf(close, from);
  return end < 0 ? code.length : end + close.length;
}

/** How a kind of quoted text is written. */
interface Quote {
  open: string;
  close: string;
  /** The character that takes the next one with it, as a backslash does; '' where none does. */
  escape: string;
  /** The closing mark written twice stands for itself. */
  doubles: boolean;
  /** May run over several lines. Otherwise it ends with its line at the latest. */
  multiline: boolean;
  kind: TokenKind;
}

function quote(open: string, options: Partial<Quote> = {}): Quote {
  return { open, close: open, escape: '\\', doubles: false, multiline: false, kind: 'string', ...options };
}

const DOUBLE = quote('"');
const SINGLE = quote("'");
/** The quotes of the languages in which a string runs over lines as it is, with no mark to join them. */
const MULTILINE_DOUBLE = quote('"', { multiline: true });
const MULTILINE_SINGLE = quote("'", { multiline: true });
const TRIPLE_DOUBLE = quote('"""', { multiline: true });
const TRIPLE_SINGLE = quote("'''", { multiline: true });
/** Quotes that take a backslash as it is and are doubled to stand for themselves, as in SQL. */
const DOUBLED_DOUBLE = quote('"', { escape: '', doubles: true });
const DOUBLED_SINGLE = quote("'", { escape: '', doubles: true });

/**
 * Where the quoted text whose inside starts at `from` ends, closing mark
 * included. Text that is never closed ends with its line, or with the code if
 * it may run over lines.
 */
function quotedEnd(code: string, from: number, rule: Quote): number {
  const { close } = rule;
  let at = from;
  while (at < code.length) {
    const char = code[at];
    if (char === rule.escape) at += 2;
    else if (char === '\n' && !rule.multiline) return at;
    else if (char === close[0] && code.startsWith(close, at)) {
      if (!rule.doubles || !code.startsWith(close, at + close.length)) return at + close.length;
      at += close.length * 2;
    } else at++;
  }
  return code.length;
}

/** Where the string that one of `quotes` opens at `at` ends, or -1 if none of them opens there. */
function stringEnd(code: string, at: number, quotes: readonly Quote[]): number {
  const rule = quotes.find((candidate) => code.startsWith(candidate.open, at));
  return rule ? quotedEnd(code, at + rule.open.length, rule) : -1;
}

/**
 * Whether a decimal point may be the last of the digits of a number when
 * `at` is what follows it, as in `1.`, `1.f` and `1.e5`: an exponent, a single
 * letter that tells the type of the number, or nothing that a name or a range
 * starts with. In `1.max(2)`, `1.f(x)` and `1..5` the point belongs to what
 * follows.
 */
function mayFollowPoint(code: string, at: number): boolean {
  const char = code[at];
  if (char === '.') return false;
  if (!isWordStart(char)) return true;
  if (char === 'e' || char === 'E') return isDigit(code[among(code[at + 1], '+-') ? at + 2 : at + 1]);
  return among(char, 'fFlLdDjJ') && !isWordChar(code[at + 1]) && code[at + 1] !== '(';
}

/**
 * Where the number starting at `start` ends. Takes in a radix prefix, digit
 * separators, one decimal point, an exponent with its sign, and the letters
 * that follow as a suffix: `0xFF`, `1_000`, `1.5e-3f`, `1.`, `10u32`, `12px`.
 * `apostrophes` allows the digit separator of C++, as in `1'000'000`.
 */
function numberEnd(code: string, start: number, apostrophes = false): number {
  const hex = code[start] === '0' && (code[start + 1] === 'x' || code[start + 1] === 'X');
  let at = start;
  let fraction = false;
  for (;;) {
    const char = code[at];
    if (isLetter(char) || isDigit(char) || char === '_') {
      at++;
      const exponent = hex ? char === 'p' || char === 'P' : char === 'e' || char === 'E';
      if (exponent && (code[at] === '+' || code[at] === '-') && isDigit(code[at + 1])) at++;
    } else if (char === '.' && !fraction && (isDigit(code[at + 1]) || (!hex && mayFollowPoint(code, at + 1)))) {
      fraction = true;
      at++;
    } else if (char === "'" && apostrophes && (isLetter(code[at + 1]) || isDigit(code[at + 1]))) at++;
    else return at;
  }
}

const NUMBER =
  /^[-+]?(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][-+]?\d+)?)$/;

/** Whether `text` is a number and nothing else, as configuration files write them. */
function isNumber(text: string): boolean {
  return NUMBER.test(text);
}

/**
 * Where the text in brackets that opens at `open` ends, counting the brackets
 * inside it and skipping over strings. Brackets that are never closed take
 * the rest of the code.
 */
function bracketedEnd(code: string, open: number): number {
  const opener = code[open];
  const closer = opener === '[' ? ']' : opener === '(' ? ')' : '}';
  let depth = 0;
  let at = open;
  while (at < code.length) {
    const char = code[at];
    if (char === '"') {
      at = quotedEnd(code, at + 1, DOUBLE);
      continue;
    }
    if (char === opener) depth++;
    else if (char === closer && --depth === 0) return at + 1;
    at++;
  }
  return code.length;
}

/**
 * Where the reference that opens with the bracket at `open` ends: `${NAME}`,
 * `$(NAME)`, `$<NAME>`. Brackets of the same kind nest. A reference that is
 * not closed on its line takes the rest of the line.
 */
function referenceEnd(code: string, open: number): number {
  const opener = code[open];
  const closer = opener === '{' ? '}' : opener === '(' ? ')' : '>';
  let depth = 0;
  for (let at = open; at < code.length && code[at] !== '\n'; at++) {
    if (code[at] === opener) depth++;
    else if (code[at] === closer && --depth === 0) return at + 1;
  }
  return lineEnd(code, open);
}

/**
 * Where the long bracket that opens at `open` ends: `[[ … ]]`, or with equal
 * signs between the brackets, `[==[ … ]==]`. -1 if none opens there.
 */
function longBracketEnd(code: string, open: number): number {
  if (code[open] !== '[') return -1;
  let level = open + 1;
  while (code[level] === '=' && level - open <= 64) level++;
  if (code[level] !== '[') return -1;
  return closedBy(code, level + 1, `]${'='.repeat(level - open - 1)}]`);
}

/**
 * Where the text ends that the delimiter at `open` starts, as the operators
 * that quote have it: `(a b)`, `{^a}`, `/a/`. A bracket is closed by its
 * partner, and brackets of its kind nest; any other character closes itself.
 * A backslash takes the next character with it. Text in brackets may run
 * over lines and takes the rest of the code if nothing closes it; other text
 * ends with its line at the latest.
 */
function delimitedEnd(code: string, open: number): number {
  const opener = code[open];
  const pair = '([{<'.indexOf(opener);
  const closer = pair < 0 ? opener : ')]}>'[pair];
  let depth = 0;
  for (let at = open + 1; at < code.length; at++) {
    const char = code[at];
    if (char === '\\') at++;
    else if (char === closer) {
      if (depth === 0) return at + 1;
      depth--;
    } else if (char === opener) depth++;
    else if (char === '\n' && pair < 0) return at;
  }
  return code.length;
}

/** A here-document that a line announces: the mark that closes it, and where the announcement ends. */
type Announced = readonly [mark: string, end: number];

/** The here-document whose closing mark is named at `at`, in quotes or without; null if no name is there. */
function heredocMark(code: string, at: number): Announced | null {
  const quoted = among(code[at], '"\'`');
  const start = quoted ? at + 1 : at;
  const end = wordEnd(code, start);
  if (end === start || isDigit(code[start]) || (quoted && code[end] !== code[at])) return null;
  return [code.slice(start, end), quoted ? end + 1 : end];
}

/**
 * Where the here-document ends whose text starts at `from`: past its closing
 * `mark`, which is the first thing on a line, or with the code if no line
 * closes it.
 */
function heredocEnd(code: string, from: number, mark: string): number {
  for (let line = from; line < code.length; line = lineEnd(code, line) + 1) {
    const start = spacesEnd(code, line);
    if (code.startsWith(mark, start) && !isWordChar(code[start + mark.length])) return start + mark.length;
  }
  return code.length;
}

/** Reads the part of `code` between `from` and `to` on its own, with `lexer`. */
function lexWithin(lexer: Lexer, code: string, from: number, to: number, emit: Emit): void {
  lexer(code.slice(from, to), (kind, end) => emit(kind, from + Math.min(end, to - from)));
  emit('plain', to);
}

// ------------------------------------------------------- programming languages

/** A token only one language has: its kind and where it ends. */
type Found = readonly [kind: TokenKind, end: number];

/**
 * Looks for a token of a language's own at `at`, where a new token starts.
 * `leads` tells that only blanks come before it on its line, and `before` is
 * the last character of the previous token, comments and blanks aside.
 */
type Special = (code: string, at: number, leads: boolean, before: string) => Found | null;

/**
 * Looks for a here-document announced at `at`: a string whose text starts on
 * the line after the one that announces it, and runs to its closing mark.
 */
type Announces = (code: string, at: number) => Announced | null;

interface BlockComment {
  open: string;
  close: string;
  /** A comment inside the comment has to be closed too. */
  nests: boolean;
}

/** What tells one programming language from another, as far as colouring it goes. */
interface Syntax {
  keywords: ReadonlySet<string>;
  /** Names of the types that are built in. */
  types: ReadonlySet<string>;
  /** Names that stand for a value: `true`, `null`. */
  constants: ReadonlySet<string>;
  /** Keywords, types and constants are told in whatever case they are written. */
  ignoreCase: boolean;
  lineComments: readonly string[];
  blockComments: readonly BlockComment[];
  quotes: readonly Quote[];
  /** Characters that names are made of, besides letters, digits and the underscore. */
  wordExtras: string;
  /** `Capitalised` names are types and `ALL_CAPS` names are constants. */
  capitals: boolean;
  /** A line that starts with `#` is a directive to the preprocessor. */
  preprocessor: boolean;
  /** The kind of `@name`, or null where that means nothing. */
  annotations: TokenKind | null;
  /** Backticks hold template literals, with code in their `${…}` holes. */
  templates: boolean;
  /** The words after which a slash starts a regular expression instead of dividing, or null without such literals. */
  regexWords: ReadonlySet<string> | null;
  /**
   * After any name a slash starts a regular expression if a blank comes
   * before it and none after, as where a method is called without brackets:
   * `split /,/` against `a / b` and `a/b`.
   */
  spacedRegex: boolean;
  /** `1'000` is one number. */
  apostrophes: boolean;
  /** The brackets that make `name!` a call when one follows it: `println!(…)`. */
  bang: string;
  /** Marks that may end a name, as in `empty?`. */
  suffixes: string;
  /** Tells a here-document where one is announced, or null in a language without them. */
  heredoc: Announces | null;
  special: Special | null;
}

interface SyntaxOptions extends Partial<Omit<Syntax, 'keywords' | 'types' | 'constants'>> {
  keywords: string;
  types?: string;
  constants?: string;
}

const C_BLOCK: BlockComment = { open: '/*', close: '*/', nests: false };
const NESTED_C_BLOCK: BlockComment = { open: '/*', close: '*/', nests: true };

/** A language written like C, unless `options` say otherwise. */
function syntax(options: SyntaxOptions): Syntax {
  return {
    ignoreCase: false,
    lineComments: ['//'],
    blockComments: [C_BLOCK],
    quotes: [DOUBLE, SINGLE],
    wordExtras: '',
    capitals: true,
    preprocessor: false,
    annotations: null,
    templates: false,
    regexWords: null,
    spacedRegex: false,
    apostrophes: false,
    bang: '',
    suffixes: '',
    heredoc: null,
    special: null,
    ...options,
    keywords: words(options.keywords),
    types: words(options.types ?? ''),
    constants: words(options.constants ?? 'true false null'),
  };
}

/** The first of `specials` that finds something. */
function either(...specials: Special[]): Special {
  return (code, at, leads, before) => {
    for (const special of specials) {
      const found = special(code, at, leads, before);
      if (found) return found;
    }
    return null;
  };
}

/** `mark` followed by a name, as `kind`: `$name`, `@name`. */
function sigil(mark: string, kind: TokenKind): Special {
  return (code, at) => (code[at] === mark && isWordStart(code[at + 1]) ? [kind, wordEnd(code, at + 1)] : null);
}

/** Where the block comment that opens at `start` ends. Never closed, it takes the rest of the code. */
function blockCommentEnd(code: string, start: number, comment: BlockComment): number {
  if (!comment.nests) return closedBy(code, start + comment.open.length, comment.close);
  let depth = 0;
  let at = start;
  while (at < code.length) {
    if (code.startsWith(comment.open, at)) {
      depth++;
      at += comment.open.length;
    } else if (code.startsWith(comment.close, at)) {
      at += comment.close.length;
      if (--depth === 0) return at;
    } else at++;
  }
  return code.length;
}

/**
 * Where the preprocessor directive that starts at `start` ends: with its
 * line, or with the last of the lines that backslashes join to it, but before
 * a comment, which is coloured as one.
 */
function directiveEnd(code: string, start: number): number {
  let at = start;
  while (at < code.length) {
    const char = code[at];
    if (char === '\n') return at;
    if (char === '/' && (code[at + 1] === '/' || code[at + 1] === '*')) return at;
    if (char === '\\') at += code[at + 1] === '\r' ? 3 : 2;
    else if (char === '"') at = quotedEnd(code, at + 1, DOUBLE);
    else at++;
  }
  return code.length;
}

/** The index of the backtick that closes the template literal read from `from`, or of the `$` of its next hole. */
function templateStop(code: string, from: number): number {
  let at = from;
  while (at < code.length) {
    const char = code[at];
    if (char === '`' || (char === '$' && code[at + 1] === '{')) return at;
    at += char === '\\' ? 2 : 1;
  }
  return code.length;
}

/** Where the regular expression whose body starts at `from` ends, flags included, or -1 if its line ends first. */
function regexEnd(code: string, from: number): number {
  let inClass = false;
  for (let at = from; at < code.length; at++) {
    const char = code[at];
    if (char === '\n') return -1;
    if (char === '\\') at++;
    else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) return wordEnd(code, at + 1);
  }
  return -1;
}

/** The words after which the next name is that of a function or of a type, where they are keywords. */
const DEFINES_FUNCTION = words('fn func fun def function sub macro');
const DEFINES_TYPE = words(
  'class struct enum interface trait union type new extends implements typename object record protocol',
);

/**
 * The kind of the name `word` that ends at `end`. `introducer` is the name
 * that comes right before it on its line, or '' if none does: after `class`
 * it is the name of a type, whatever it looks like.
 */
function wordKind(
  rules: Syntax,
  code: string,
  end: number,
  word: string,
  introducer: string,
  member: boolean,
): TokenKind {
  const call = code[end - 1] === '!' || code[end] === '(';
  if (!member) {
    const name = rules.ignoreCase ? word.toLowerCase() : word;
    if (rules.keywords.has(name)) return 'keyword';
    if (rules.constants.has(name)) return 'constant';
    if (rules.types.has(name)) return 'type';
    const defines = rules.ignoreCase ? introducer.toLowerCase() : introducer;
    if (defines !== '' && rules.keywords.has(defines)) {
      if (DEFINES_TYPE.has(defines)) return 'type';
      // `fun String.shout()` and `function out = name(in)` name something else first.
      const named = DEFINES_FUNCTION.has(defines) && code[end] !== '.' && code[end] !== ':';
      if (named && code[spacesEnd(code, end)] !== '=') return 'function';
    }
  }
  if (call) return 'function';
  if (rules.capitals && isAllCaps(word)) return 'constant';
  // After a dot a capital starts a field or a method (`list.Count`) more often than a type.
  return rules.capitals && !member && isCapitalised(word) ? 'type' : 'plain';
}

const PUNCTUATION = '()[]{},;.:';
const OPERATORS = '+-*/%=<>!&|^~?@#';
/** The characters after which a slash cannot be a division. */
const BEFORE_REGEX = '(,=:[!&|?{;+-*%>~^';

/** A lexer for the programming language that `options` describe. */
function codeLexer(options: SyntaxOptions): Lexer {
  const rules = syntax(options);
  return (code, emit) => {
    let at = 0;
    let leads = true;
    let before = '';
    /** The previous token if it was a name, comments and blanks aside. */
    let lastWord = '';
    /**
     * The name that may make the next one that of a type or of a function, as
     * `class` and `fn` do: the previous token, if it was a name on this line,
     * and not one that follows a dot or the colons of a scope.
     */
    let introducer = '';
    /** No regular expression is looked for before this index: one was, and its line ended first. */
    let noRegexBefore = 0;
    /** For every template literal hole that is open, the number of braces open inside it. */
    const holes: number[] = [];
    /** The closing marks of the here-documents that the line being read has announced. */
    const heredocs: string[] = [];

    const take = (kind: TokenKind, end: number, word = ''): void => {
      emit(kind, end);
      before = code[end - 1];
      lastWord = word;
      introducer = word;
      leads = false;
      at = end;
    };

    /** Reads on in a template literal from `from`, up to its end or to its next hole. */
    const template = (from: number): void => {
      const stop = templateStop(code, from);
      if (code[stop] === '$') {
        emit('string', stop);
        take('punctuation', stop + 2);
        holes.push(0);
      } else take('string', Math.min(stop + 1, code.length));
    };

    while (at < code.length) {
      const char = code[at];

      if (char === '\n' && heredocs.length > 0) {
        // The texts of the here-documents that the line announced follow it, one after the other.
        emit('plain', ++at);
        let end = at;
        for (const mark of heredocs.splice(0)) end = heredocEnd(code, end, mark);
        if (end > at) take('string', end);
        continue;
      }
      if (isBlank(char)) {
        let end = at;
        for (; isBlank(code[end]) && !(code[end] === '\n' && heredocs.length > 0); end++) {
          if (code[end] !== '\n') continue;
          leads = true;
          introducer = '';
        }
        emit('plain', end);
        at = end;
        continue;
      }

      const found = rules.special === null ? null : rules.special(code, at, leads, before);
      if (found && found[1] > at) {
        take(found[0], found[1]);
        continue;
      }
      const announced = rules.heredoc === null ? null : rules.heredoc(code, at);
      if (announced) {
        heredocs.push(announced[0]);
        take('string', announced[1]);
        continue;
      }

      if (char === '#' && ((at === 0 && code[1] === '!' && code[2] !== '[') || (leads && rules.preprocessor))) {
        take('meta', at === 0 && code[1] === '!' ? lineEnd(code, at) : directiveEnd(code, at));
        continue;
      }

      const block = rules.blockComments.find((comment) => code.startsWith(comment.open, at));
      if (block || rules.lineComments.some((mark) => code.startsWith(mark, at))) {
        at = block ? blockCommentEnd(code, at, block) : lineEnd(code, at);
        emit('comment', at);
        continue;
      }

      const quoted = rules.quotes.find((rule) => code.startsWith(rule.open, at));
      if (quoted) {
        take(quoted.kind, quotedEnd(code, at + quoted.open.length, quoted));
        continue;
      }
      if (char === '`' && rules.templates) {
        template(at + 1);
        continue;
      }

      // `.5` is a number, but not after a value (`t.0`) or another dot (`1..5`).
      const fraction = char === '.' && isDigit(code[at + 1]) && !isWordChar(before) && !among(before, ')].');
      if (isDigit(char) || fraction) {
        take('number', numberEnd(code, at, rules.apostrophes));
        continue;
      }

      if (isWordStart(char) || among(char, rules.wordExtras)) {
        let end = at + 1;
        while (isWordChar(code[end]) || among(code[end], rules.wordExtras)) end++;
        if (code[end] === '!' && among(code[end + 1], rules.bang)) end++;
        else if (among(code[end], rules.suffixes) && code[end + 1] !== '=') end++;
        const word = code.slice(at, end);
        // A name right after one dot is a member; after two it follows a range or a spread: `0..n`, `...args`.
        const member = code[at - 1] === '.' && code[at - 2] !== '.';
        const scoped = code[at - 1] === ':' && code[at - 2] === ':';
        take(wordKind(rules, code, end, word, introducer, member), end, word);
        // A name that is asked of something introduces nothing, whatever it is called: `action.type`, `String::class`.
        if (member || scoped) introducer = '';
        continue;
      }

      if (char === '@' && rules.annotations && isWordStart(code[at + 1])) {
        take(rules.annotations, dottedNameEnd(code, at + 1));
        continue;
      }

      if (char === '/' && rules.regexWords && at >= noRegexBefore) {
        const spaced = rules.spacedRegex && isBlank(code[at - 1]) && !isBlank(code[at + 1]) && code[at + 1] !== '=';
        const afterWord = spaced || rules.regexWords.has(lastWord);
        const mayStart = lastWord ? afterWord : before === '' || among(before, BEFORE_REGEX);
        const end = mayStart ? regexEnd(code, at + 1) : -1;
        if (end >= 0) {
          take('string', end);
          continue;
        }
        if (mayStart) noRegexBefore = lineEnd(code, at);
      }

      if (holes.length > 0 && char === '{') holes[holes.length - 1]++;
      if (holes.length > 0 && char === '}') {
        if (holes[holes.length - 1] === 0) {
          holes.pop();
          emit('punctuation', at + 1);
          template(at + 1);
          continue;
        }
        holes[holes.length - 1]--;
      }

      if (char === ':' && code[at + 1] === '=') take('operator', at + 2);
      else take(among(char, PUNCTUATION) ? 'punctuation' : among(char, OPERATORS) ? 'operator' : 'plain', at + 1);
    }
  };
}

// --------------------------------------------- tokens of single languages

/** A string of C with a prefix (`L"…"`, `u8'x'`) and, with `rawStrings`, a raw string of C++: `R"tag(…)tag"`. */
function prefixedString(rawStrings: boolean): Special {
  return (code, at) => {
    let mark = at;
    if (code.startsWith('u8', at)) mark += 2;
    else if (among(code[at], 'uUL')) mark += 1;
    if (rawStrings && code[mark] === 'R' && code[mark + 1] === '"') {
      // The tag between the quote and the bracket is at most 16 characters long.
      const inTag = (char: string): boolean => char !== undefined && !isBlank(char) && !among(char, '()\\"');
      let open = mark + 2;
      while (open - mark < 18 && inTag(code[open])) open++;
      return code[open] === '(' ? ['string', closedBy(code, open + 1, `)${code.slice(mark + 2, open)}"`)] : null;
    }
    if (mark === at || !among(code[mark], '"\'')) return null;
    return ['string', quotedEnd(code, mark + 1, code[mark] === '"' ? DOUBLE : SINGLE)];
  };
}

/** `[[nodiscard]]` and the like: names in double brackets, closed on their line. */
const bracketAttribute: Special = (code, at) => {
  if (code[at] !== '[' || code[at + 1] !== '[' || !isWordStart(code[at + 2])) return null;
  for (let end = at + 3; end - at < 200; end++) {
    const char = code[end];
    if (char === ']') return code[end + 1] === ']' ? ['meta', end + 2] : null;
    if (char === undefined || char === '\n' || among(char, '[;{}')) return null;
  }
  return null;
};

/**
 * A quote that opens a character (`'a'`, `'\n'`) gives a string. One that
 * opens a lifetime or a label (`'a`, `'static`) gives a variable, and its
 * line stays out of it.
 */
const characterOrLabel: Special = (code, at) => {
  if (code[at] !== "'") return null;
  if (code[at + 1] === '\\') return ['string', quotedEnd(code, at + 1, SINGLE)];
  const width = (code.codePointAt(at + 1) ?? 0) > 0xffff ? 2 : 1;
  if (code[at + 1] !== "'" && code[at + 1 + width] === "'") return ['string', at + 2 + width];
  return isWordStart(code[at + 1]) ? ['variable', wordEnd(code, at + 1)] : null;
};

/** Attributes (`#[derive(Debug)]`) and the strings with a prefix: `b"…"`, `r"…"`, `br#"…"#`, `b'x'`. */
const rustToken: Special = (code, at) => {
  const char = code[at];
  if (char === '#' && (code[at + 1] === '[' || (code[at + 1] === '!' && code[at + 2] === '['))) {
    return ['meta', bracketedEnd(code, code[at + 1] === '[' ? at + 1 : at + 2)];
  }
  if (char !== 'b' && char !== 'c' && char !== 'r') return null;
  const raw = char === 'r' || code[at + 1] === 'r';
  const mark = at + (raw && char !== 'r' ? 2 : 1);
  if (raw) {
    // The language itself allows no more than 255 hashes.
    let open = mark;
    while (code[open] === '#' && open - mark < 255) open++;
    return code[open] === '"' ? ['string', closedBy(code, open + 1, `"${'#'.repeat(open - mark)}`)] : null;
  }
  if (code[mark] === '"') return ['string', quotedEnd(code, mark + 1, MULTILINE_DOUBLE)];
  return char === 'b' && code[mark] === "'" ? ['string', quotedEnd(code, mark + 1, SINGLE)] : null;
};

/** Raw strings in hashes (`#"…"#`) and the words that start with one: `#if`, `#selector`. */
const swiftToken: Special = (code, at) => {
  if (code[at] !== '#') return null;
  let open = at + 1;
  while (code[open] === '#' && open - at < 16) open++;
  if (code[open] === '"') return ['string', closedBy(code, open + 1, `"${'#'.repeat(open - at)}`)];
  return isLetter(code[at + 1]) ? ['meta', wordEnd(code, at + 1)] : null;
};

const VERBATIM = quote('"', { escape: '', doubles: true, multiline: true });

/** Strings with a prefix: verbatim `@"…"`, interpolated `$"…"`, both, and raw `$"""…"""`. */
const csharpString: Special = (code, at) => {
  let open = at;
  while (among(code[open], '@$') && open - at < 3) open++;
  if (open === at || code[open] !== '"') return null;
  if (code.startsWith('"""', open)) return ['string', closedBy(code, open + 3, '"""')];
  return ['string', quotedEnd(code, open + 1, code.slice(at, open).includes('@') ? VERBATIM : DOUBLE)];
};

/** Whether the last thing before `at`, blanks aside, is the `?>` that ends the code. */
function followsCloseTag(code: string, at: number): boolean {
  let end = at;
  while (end > 0 && isBlank(code[end - 1])) end--;
  return code[end - 1] === '>' && code[end - 2] === '?';
}

/**
 * Variables, attributes (`#[Route('/')]`), and what tells the code from the
 * markup it may sit in: the marks that open and close it (`<?php`, `?>`), and
 * the markup itself, which stays plain. Markup is what follows a `?>` up to
 * the next `<?`, and what the text starts with if that is a tag.
 */
const phpToken: Special = (code, at, _leads, before) => {
  const char = code[at];
  const next = code[at + 1];
  if (char === '<' && next === '?') {
    return ['meta', at + (code.startsWith('php', at + 2) ? 5 : code[at + 2] === '=' ? 3 : 2)];
  }
  if ((char === '<' && before === '') || (before === '>' && followsCloseTag(code, at))) {
    const open = code.indexOf('<?', at);
    return ['plain', open < 0 ? code.length : open];
  }
  if (char === '?' && next === '>') return ['meta', at + 2];
  if (char === '$' && isWordStart(next)) return ['variable', wordEnd(code, at + 1)];
  if (char === '#' && next === '[') return ['meta', bracketedEnd(code, at + 1)];
  if (char === '#' || (char === '/' && next === '/')) {
    // A comment ends before its line does where the code ends there: `// done ?>`.
    for (let close = at; close < code.length && code[close] !== '\n'; close++) {
      if (code[close] === '?' && code[close + 1] === '>') return ['comment', close];
    }
  }
  return null;
};

/** `@"…"` strings, and the keywords that start with `@`: `@interface`, `@end`. */
const objectiveCToken: Special = (code, at) => {
  if (code[at] !== '@') return null;
  if (code[at + 1] === '"') return ['string', quotedEnd(code, at + 2, DOUBLE)];
  return isLetter(code[at + 1]) ? ['keyword', wordEnd(code, at + 1)] : null;
};

/** A line of a multiline string: everything after `\\`. */
const zigLineString: Special = (code, at) =>
  code[at] === '\\' && code[at + 1] === '\\' ? ['string', lineEnd(code, at)] : null;

/** Raw strings: `r'…'`, `r"…"`, and the same in triple quotes. */
const dartRawString: Special = (code, at) => {
  const mark = code[at + 1];
  if (code[at] !== 'r' || !among(mark, '"\'')) return null;
  if (code.startsWith(mark.repeat(3), at + 1)) return ['string', closedBy(code, at + 4, mark.repeat(3))];
  return ['string', quotedEnd(code, at + 2, quote(mark, { escape: '' }))];
};

/** Interpolated strings: `s"…"`, `f"…"`, `raw"…"`. */
const scalaInterpolated: Special = (code, at) => {
  const prefix = code.startsWith('raw"', at) ? 3 : among(code[at], 'sf') && code[at + 1] === '"' ? 1 : 0;
  return prefix > 0 ? ['string', stringEnd(code, at + prefix, [TRIPLE_DOUBLE, DOUBLE])] : null;
};

const PYTHON_QUOTES = [TRIPLE_DOUBLE, TRIPLE_SINGLE, DOUBLE, SINGLE];

/** Decorators, which start their line, and the strings with a prefix: `r'…'`, `b"…"`, `f"…"`, `Rb'''…'''`. */
const pythonToken: Special = (code, at, leads) => {
  const char = code[at];
  if (char === '@' && leads && isWordStart(code[at + 1])) return ['meta', dottedNameEnd(code, at + 1)];
  if (!among(char, 'rRbBfFuU')) return null;
  const mark = among(code[at + 1], 'rRbBfF') ? at + 2 : at + 1;
  return among(code[mark], '"\'') ? ['string', stringEnd(code, mark, PYTHON_QUOTES)] : null;
};

/** `@name` and `@@name`. */
const atName: Special = (code, at) => {
  if (code[at] !== '@') return null;
  const name = code[at + 1] === '@' ? at + 2 : at + 1;
  return isWordStart(code[name]) ? ['variable', wordEnd(code, name)] : null;
};

/** `:name`, where the colon follows no name, bracket, comparison or other colon, as it does in `a ? b:c` and `A::B`. */
const symbol: Special = (code, at) => {
  const previous = code[at - 1];
  if (code[at] !== ':' || !isWordStart(code[at + 1]) || isWordChar(previous) || among(previous, ':)]<>')) return null;
  const end = wordEnd(code, at + 1);
  return ['constant', among(code[end], '?!') ? end + 1 : end];
};

/** Past the lines from the mark at `at` to the line that starts with `close`, if `at` starts a line; else -1. */
function sectionEnd(code: string, at: number, close: string): number {
  if (at > 0 && code[at - 1] !== '\n') return -1;
  const last = code.indexOf(`\n${close}`, at);
  return last < 0 ? code.length : lineEnd(code, last + 1);
}

/**
 * A here-document as Ruby and Perl announce one: `<<~NAME`, `<<-NAME`,
 * `<<NAME`, `<<'NAME'`. Without a dash the same signs may shift what comes
 * before them, as in `list <<item`, `out <<"text"` and `1<<BITS`: then only a
 * name in capitals announces one, and only where no value comes right before
 * the signs.
 */
const scriptHeredoc: Announces = (code, at) => {
  if (code[at] !== '<' || code[at + 1] !== '<') return null;
  const dashed = among(code[at + 2], '~-');
  const found = heredocMark(code, dashed ? at + 3 : at + 2);
  if (!found || dashed) return found;
  const shifts = isWordChar(code[at - 1]) || among(code[at - 1], ')]}');
  return isAllCaps(found[0]) && !shifts ? found : null;
};

/**
 * Text between delimiters of its own choosing: `%w[a b]`, `%q(it's)`,
 * `%r{^/}i`, `%(text)`. Right after a value the sign divides instead.
 */
const rubyPercent: Special = (code, at) => {
  if (code[at] !== '%' || isWordChar(code[at - 1]) || among(code[at - 1], ')]}"\'')) return null;
  const lettered = among(code[at + 1], 'wWiIqQrsx');
  const open = lettered ? at + 2 : at + 1;
  return among(code[open], lettered ? '([{<|/!' : '([{') ? ['string', wordEnd(code, delimitedEnd(code, open))] : null;
};

/**
 * Comments between `=begin` and `=end`, symbols, text between delimiters,
 * and the variables with a sigil: `@name`, `@@name`, `$name`.
 */
const rubyToken: Special = either(
  (code, at) => {
    const end = code.startsWith('=begin', at) ? sectionEnd(code, at, '=end') : -1;
    return end >= 0 ? ['comment', end] : null;
  },
  symbol,
  rubyPercent,
  atName,
  sigil('$', 'variable'),
);

/** Long comments (`--[[ … ]]`) and long strings (`[[ … ]]`, `[==[ … ]==]`). */
const luaLongBracket: Special = (code, at) => {
  const comment = code.startsWith('--[', at) ? longBracketEnd(code, at + 2) : -1;
  if (comment >= 0) return ['comment', comment];
  const end = longBracketEnd(code, at);
  return end >= 0 ? ['string', end] : null;
};

/** Operators between percent signs: `%in%`, `%>%`, `%%`. */
const rInfix: Special = (code, at) => {
  if (code[at] !== '%') return null;
  for (let end = at + 1; end - at < 20; end++) {
    if (code[end] === '%') return ['operator', end + 1];
    if (code[end] === undefined || isBlank(code[end])) return null;
  }
  return null;
};

/** The operators of Perl that quote one text (`m/…/`, `qw(…)`), and those that quote two: `s/…/…/`, `tr/…/…/`. */
const PERL_QUOTERS = words('m q qq qr qw qx');
const PERL_REPLACERS = words('s tr y');
/** What may open the text that such an operator quotes. */
const PERL_DELIMITERS = '/|!#%,@{[(<';

/**
 * Text that an operator quotes between delimiters of its own choosing, with
 * the flags after it: `m{^a}i`, `qw(a b)`, `s/a/b/g`. The name of the operator
 * is one only where a delimiter follows it at once and no sigil, arrow or
 * dash comes before: `$s`, `->y`, `-s $file` and `(s => 1)` are none.
 */
const perlQuoted: Special = (code, at) => {
  if (!isLetter(code[at]) || among(code[at - 1], '$@%&>:-')) return null;
  const open = wordEnd(code, at);
  if (open - at > 2 || !among(code[open], PERL_DELIMITERS)) return null;
  const name = code.slice(at, open);
  const replaces = PERL_REPLACERS.has(name);
  if (!replaces && !PERL_QUOTERS.has(name)) return null;
  let end = delimitedEnd(code, open);
  if (replaces) {
    // After brackets the second text has delimiters of its own (`s{a}{b}`); else it shares the middle one: `s/a/b/`.
    const bracketed = among(code[open], '([{<');
    const second = bracketed ? spacesEnd(code, end) : end - 1;
    const opens = bracketed ? among(code[second], PERL_DELIMITERS) : code[second] === code[open];
    if (opens) end = delimitedEnd(code, second);
  }
  return ['string', wordEnd(code, end)];
};

/** Variables (`$name`, `@list`, `%table`, `$#list`, `${name}`) and the documentation between `=pod` and `=cut`. */
const perlToken: Special = (code, at) => {
  const char = code[at];
  const next = code[at + 1];
  if (char === '$') {
    if (next === '{') return ['variable', referenceEnd(code, at + 1)];
    if (next === '#') return ['variable', wordEnd(code, at + 2)];
    if (!isWordChar(next)) return among(next, '!@/\\,;.&\'"`') ? ['variable', at + 2] : null;
    let end = wordEnd(code, at + 1);
    while (code.startsWith('::', end) && isWordStart(code[end + 2])) end = wordEnd(code, end + 2);
    return ['variable', end];
  }
  if (char === '@' && (isWordStart(next) || next === '$' || next === '{')) {
    return ['variable', isWordStart(next) ? wordEnd(code, at + 1) : at + 1];
  }
  // `%name` is a table unless the percent sign divides, which it does right after a value.
  const divides = isWordChar(code[at - 1]) || among(code[at - 1], ')]}');
  if (char === '%' && isWordStart(next) && !divides) return ['variable', wordEnd(code, at + 1)];
  if (char === '=' && isLetter(next)) {
    const end = sectionEnd(code, at, '=cut');
    return end >= 0 ? ['comment', end] : null;
  }
  return null;
};

const POWERSHELL_OPERATORS = words(
  'eq ne gt ge lt le like notlike match notmatch contains notcontains in notin replace split join is isnot as and ' +
    'or not xor band bor bnot bxor shl shr f ceq cne cgt clt clike cmatch ieq ine ilike imatch',
);

/**
 * Variables (`$name`, `$env:PATH`, `${a b}`), here-strings (`@"` to `"@`),
 * types in brackets (`[string]`), parameters and operators that start with a
 * dash (`-Path`, `-eq`), and commands named `Verb-Noun`.
 */
const powershellToken: Special = (code, at, _leads, before) => {
  const char = code[at];
  const next = code[at + 1];
  if (char === '$') {
    if (next === '{') return ['variable', referenceEnd(code, at + 1)];
    if (!isWordStart(next) && !among(next, '?$^')) return null;
    let end = isWordStart(next) ? wordEnd(code, at + 1) : at + 2;
    if (code[end] === ':' && isWordStart(code[end + 1])) end = wordEnd(code, end + 1);
    const name = code.slice(at + 1, end).toLowerCase();
    return [name === 'true' || name === 'false' || name === 'null' ? 'constant' : 'variable', end];
  }
  if (char === '@') {
    if (among(next, '"\'')) return ['string', closedBy(code, at + 2, `\n${next}@`)];
    return isWordStart(next) ? ['variable', wordEnd(code, at + 1)] : null;
  }
  if (char === '[' && isLetter(next) && !isWordChar(before) && !among(before, ')]')) {
    let end = at + 1;
    while (isWordChar(code[end]) || code[end] === '.') end++;
    if (code.startsWith('[]', end)) end += 2;
    return code[end] === ']' ? ['type', end + 1] : null;
  }
  if (char === '-' && isLetter(next) && (at === 0 || isBlank(code[at - 1]))) {
    const end = wordEnd(code, at + 1);
    return [POWERSHELL_OPERATORS.has(code.slice(at + 1, end).toLowerCase()) ? 'operator' : 'attribute', end];
  }
  if (!isLetter(char)) return null;
  let end = at + 1;
  while (isLetter(code[end])) end++;
  if (code[end] !== '-' || !isLetter(code[end + 1])) return null;
  while (isWordChar(code[end]) || code[end] === '-') end++;
  return ['function', end];
};

/** A string of SQL in which a backslash takes the next character with it, as it does in MySQL. */
const BACKSLASHED_SINGLE = quote("'", { doubles: true, multiline: true });

/**
 * Variables and parameters (`@name`, `@@name`, `$1`, `:name`), and the
 * strings of PostgreSQL in which a backslash escapes: `E'it\'s'`.
 */
const sqlToken: Special = either(
  atName,
  (code, at) => (code[at] === '$' && isDigit(code[at + 1]) ? ['variable', wordEnd(code, at + 1)] : null),
  (code, at) => {
    const escaped = among(code[at], 'eE') && code[at + 1] === "'";
    return escaped ? ['string', quotedEnd(code, at + 2, BACKSLASHED_SINGLE)] : null;
  },
  (code, at) => {
    const named = code[at] === ':' && isWordStart(code[at + 1]) && !isWordChar(code[at - 1]) && code[at - 1] !== ':';
    return named ? ['variable', wordEnd(code, at + 1)] : null;
  },
);

/** A quote right after a name, a closing bracket, a dot or another quote transposes; anywhere else it opens text. */
function isTranspose(code: string, at: number): boolean {
  return isWordChar(code[at - 1]) || among(code[at - 1], ")]}'.");
}

/** Text in single quotes, which also transpose, and the comments between lines of `%{` and `%}`. */
const matlabToken: Special = (code, at, leads) => {
  const char = code[at];
  if (char === "'" && isTranspose(code, at)) return ['operator', at + 1];
  if (char === "'") return ['string', quotedEnd(code, at + 1, DOUBLED_SINGLE)];
  if (char === '%' && leads && code[at + 1] === '{') {
    const rest = code[spacesEnd(code, at + 2)];
    if (rest === undefined || rest === '\n' || rest === '\r') return ['comment', closedBy(code, at + 2, '%}')];
  }
  return null;
};

/** Characters in single quotes, which also transpose, symbols, and strings with a prefix: `r"…"`, `raw"…"`. */
const juliaToken: Special = (code, at, leads, before) => {
  const char = code[at];
  if (char === "'") return isTranspose(code, at) ? ['operator', at + 1] : characterOrLabel(code, at, leads, before);
  if (!isLetter(char)) return symbol(code, at, leads, before);
  const end = wordEnd(code, at);
  return code[end] === '"' ? ['string', stringEnd(code, end, [TRIPLE_DOUBLE, MULTILINE_DOUBLE])] : null;
};

// -------------------------------------------------------------- the C family

const C_KEYWORDS =
  'auto break case const continue default do else enum extern for goto if inline register restrict return sizeof ' +
  'static struct switch typedef union volatile while alignas alignof constexpr static_assert thread_local typeof ' +
  '_Alignas _Alignof _Atomic _Generic _Noreturn _Static_assert _Thread_local';
const C_TYPES =
  'void char short int long float double signed unsigned bool _Bool size_t ssize_t ptrdiff_t intptr_t uintptr_t ' +
  'int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t wchar_t char8_t char16_t char32_t va_list FILE';

const lexC = codeLexer({
  keywords: C_KEYWORDS,
  types: C_TYPES,
  constants: 'true false NULL nullptr',
  preprocessor: true,
  apostrophes: true,
  special: either(prefixedString(false), bracketAttribute),
});

const lexCpp = codeLexer({
  keywords:
    `${C_KEYWORDS} and and_eq asm bitand bitor catch class compl concept const_cast consteval constinit co_await ` +
    'co_return co_yield decltype delete dynamic_cast explicit export final friend import module mutable namespace ' +
    'new noexcept not not_eq operator or or_eq override private protected public reinterpret_cast requires ' +
    'static_cast template this throw try typeid typename using virtual xor xor_eq ' +
    '__global__ __device__ __host__ __forceinline__ __noinline__',
  types:
    `${C_TYPES} string wstring string_view vector unordered_map unordered_set pair tuple optional variant ` +
    'unique_ptr shared_ptr weak_ptr',
  constants: 'true false NULL nullptr',
  preprocessor: true,
  apostrophes: true,
  special: either(prefixedString(true), bracketAttribute),
});

const lexObjectiveC = codeLexer({
  keywords: `${C_KEYWORDS} self super in out inout nonatomic atomic strong weak copy assign retain readonly readwrite`,
  types: `${C_TYPES} id instancetype BOOL SEL IMP Class NSInteger NSUInteger CGFloat`,
  constants: 'true false NULL nullptr nil Nil YES NO',
  preprocessor: true,
  special: either(objectiveCToken, prefixedString(false)),
});

const lexCsharp = codeLexer({
  keywords:
    'abstract as async await base break case catch checked class const continue default delegate do else enum event ' +
    'explicit extern finally fixed for foreach get global goto if implicit in init interface internal is lock nameof ' +
    'namespace new operator out override params partial private protected public readonly record ref required ' +
    'return sealed set sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using var ' +
    'virtual volatile when where while with yield',
  types:
    'bool byte char decimal double dynamic float int long nint nuint object sbyte short string uint ulong ushort ' +
    'void',
  quotes: [TRIPLE_DOUBLE, DOUBLE, SINGLE],
  preprocessor: true,
  special: csharpString,
});

const lexJava = codeLexer({
  keywords:
    'abstract assert break case catch class const continue default do else enum exports extends final finally for ' +
    'goto if implements import instanceof interface module native new package permits private protected public ' +
    'record requires return sealed static strictfp super switch synchronized this throw throws transient try var ' +
    'volatile while yield',
  types: 'boolean byte char double float int long short void',
  quotes: [TRIPLE_DOUBLE, DOUBLE, SINGLE],
  wordExtras: '$',
  annotations: 'meta',
});

const lexKotlin = codeLexer({
  keywords:
    'abstract actual annotation as break by catch class companion const constructor continue crossinline data do ' +
    'else enum expect external final finally for fun get if import in infix init inline inner interface internal is ' +
    'lateinit noinline object open operator out override package private protected public reified return sealed ' +
    'set super suspend tailrec this throw try typealias val var vararg when where while',
  blockComments: [NESTED_C_BLOCK],
  quotes: [TRIPLE_DOUBLE, DOUBLE, SINGLE],
  annotations: 'meta',
});

const lexSwift = codeLexer({
  keywords:
    'actor any as associatedtype async await break case catch class continue convenience default defer deinit ' +
    'didSet do dynamic else enum extension fallthrough fileprivate final for func get guard if import in indirect ' +
    'infix init inout internal is isolated lazy let mutating nonisolated nonmutating open operator optional ' +
    'override postfix precedencegroup prefix private protocol public repeat required rethrows return self Self set ' +
    'some static struct subscript super switch throw throws try typealias unowned var weak where while willSet',
  constants: 'true false nil',
  blockComments: [NESTED_C_BLOCK],
  quotes: [TRIPLE_DOUBLE, DOUBLE],
  annotations: 'meta',
  special: swiftToken,
});

const lexGo = codeLexer({
  keywords:
    'break case chan const continue default defer else fallthrough for func go goto if import interface map package ' +
    'range return select struct switch type var',
  types:
    'any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string ' +
    'uint uint8 uint16 uint32 uint64 uintptr',
  constants: 'true false nil iota',
  quotes: [DOUBLE, SINGLE, quote('`', { escape: '', multiline: true })],
  // A capital exports a name, whatever it names: fields and functions have one as often as types.
  capitals: false,
});

const lexRust = codeLexer({
  keywords:
    'as async await break const continue crate dyn else enum extern fn for if impl in let loop macro_rules match mod ' +
    'move mut pub ref return self Self static struct super trait type union unsafe use where while yield',
  types: 'bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize',
  constants: 'true false None',
  blockComments: [NESTED_C_BLOCK],
  quotes: [MULTILINE_DOUBLE],
  bang: '([{',
  special: either(rustToken, characterOrLabel),
});

const JAVASCRIPT_KEYWORDS =
  'as async await break case catch class const continue debugger default delete do else export extends finally for ' +
  'from function if import in instanceof let new of return static super switch this throw try typeof var while ' +
  'with yield';
/** The words after which a slash opens a regular expression. */
const JAVASCRIPT_REGEX_WORDS = words('return typeof instanceof in of new delete void throw case do else yield await');

const lexJavascript = codeLexer({
  keywords: `${JAVASCRIPT_KEYWORDS} void`,
  constants: 'true false null undefined NaN Infinity',
  wordExtras: '$',
  annotations: 'meta',
  templates: true,
  regexWords: JAVASCRIPT_REGEX_WORDS,
});

const lexTypescript = codeLexer({
  keywords:
    `${JAVASCRIPT_KEYWORDS} abstract accessor asserts declare enum implements infer interface is keyof module ` +
    'namespace override private protected public readonly satisfies type',
  types: 'any bigint boolean never number object string symbol unknown void',
  constants: 'true false null undefined NaN Infinity',
  wordExtras: '$',
  annotations: 'meta',
  templates: true,
  regexWords: JAVASCRIPT_REGEX_WORDS,
});

const lexPhp = codeLexer({
  keywords:
    'abstract and array as break callable case catch class clone const continue declare default do echo else elseif ' +
    'empty enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function ' +
    'global goto if implements include include_once instanceof insteadof interface isset list match namespace new ' +
    'or print private protected public readonly require require_once return static switch throw trait try unset ' +
    'use var while xor yield',
  types: 'bool float int string void mixed iterable object never self parent',
  constants: 'true false null TRUE FALSE NULL',
  lineComments: ['//', '#'],
  quotes: [MULTILINE_DOUBLE, MULTILINE_SINGLE],
  heredoc: (code, at) => (code.startsWith('<<<', at) ? heredocMark(code, spacesEnd(code, at + 3)) : null),
  special: phpToken,
});

const lexScala = codeLexer({
  keywords:
    'abstract case catch class def do else enum export extends final finally for forSome given if implicit import ' +
    'infix inline lazy match new object opaque override package private protected return sealed super then this ' +
    'throw trait try type using val var while with yield',
  blockComments: [NESTED_C_BLOCK],
  quotes: [TRIPLE_DOUBLE, DOUBLE],
  annotations: 'meta',
  special: either(scalaInterpolated, characterOrLabel),
});

const lexDart = codeLexer({
  keywords:
    'abstract as assert async await base break case catch class const continue covariant default deferred do else ' +
    'enum export extends extension external factory final finally for get hide if implements import in interface ' +
    'is late library mixin new on operator part required rethrow return sealed set show static super switch sync ' +
    'this throw try typedef var when while with yield',
  types: 'bool double dynamic int num void',
  blockComments: [NESTED_C_BLOCK],
  quotes: [TRIPLE_DOUBLE, TRIPLE_SINGLE, DOUBLE, SINGLE],
  wordExtras: '$',
  annotations: 'meta',
  special: dartRawString,
});

const lexZig = codeLexer({
  keywords:
    'addrspace align allowzero and anyframe anytype asm async await break callconv catch comptime const continue ' +
    'defer else enum errdefer error export extern fn for if inline linksection noalias noinline nosuspend opaque or ' +
    'orelse packed pub resume return struct suspend switch test threadlocal try union unreachable usingnamespace ' +
    'var volatile while',
  types:
    'bool void noreturn type anyerror anyopaque comptime_int comptime_float isize usize f16 f32 f64 f80 f128 ' +
    'i8 i16 i32 i64 i128 u1 u8 u16 u32 u64 u128 c_char c_short c_int c_uint c_long c_ulong c_longlong',
  constants: 'true false null undefined',
  blockComments: [NESTED_C_BLOCK],
  annotations: 'function',
  special: zigLineString,
});

const lexShader = codeLexer({
  keywords:
    'alias attribute break case cbuffer centroid const continue continuing default diagnostic discard do else ' +
    'enable flat fn for highp if in inline inout invariant layout let loop lowp mediump namespace noperspective out ' +
    'override pass precision register return smooth static struct subroutine switch technique typedef uniform var ' +
    'varying while',
  types:
    'void bool int uint float double half vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 ' +
    'dvec2 dvec3 dvec4 mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 sampler ' +
    'sampler1D sampler2D sampler3D samplerCube sampler2DArray sampler2DShadow samplerCubeShadow float2 float3 ' +
    'float4 float2x2 float3x3 float4x4 int2 int3 int4 uint2 uint3 uint4 f16 f32 i32 u32 vec2f vec3f vec4f vec2i ' +
    'vec3i vec4i vec2u vec3u vec4u mat2x2f mat3x3f mat4x4f texture_2d texture_3d texture_cube array atomic ptr',
  constants: 'true false',
  preprocessor: true,
  annotations: 'meta',
});

const lexProtobuf = codeLexer({
  keywords:
    'syntax import package option message enum service rpc returns stream repeated optional required oneof map ' +
    'reserved extensions extend to max public weak group',
  types: 'double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes',
  constants: 'true false',
});

const lexGraphql = codeLexer({
  keywords:
    'query mutation subscription fragment on type interface union enum input scalar schema extend directive ' +
    'implements repeatable',
  types: 'Int Float String Boolean ID',
  lineComments: ['#'],
  blockComments: [],
  quotes: [TRIPLE_DOUBLE, DOUBLE],
  annotations: 'meta',
  special: sigil('$', 'variable'),
});

// ------------------------------------------------------- scripting languages

const lexPython = codeLexer({
  keywords:
    'and as assert async await break class continue def del elif else except finally for from global if import in ' +
    'is lambda nonlocal not or pass raise return try while with yield',
  types: 'int float str bool bytes list dict set tuple object complex frozenset bytearray',
  constants: 'True False None NotImplemented Ellipsis',
  lineComments: ['#'],
  blockComments: [],
  quotes: PYTHON_QUOTES,
  special: pythonToken,
});

const lexRuby = codeLexer({
  keywords:
    'alias and begin BEGIN break case class def defined? do else elsif end END ensure for if in module next not or ' +
    'redo rescue retry return self super then undef unless until when while yield require require_relative include ' +
    'extend attr_accessor attr_reader attr_writer private protected public raise loop lambda proc',
  constants: 'true false nil',
  lineComments: ['#'],
  blockComments: [],
  quotes: [MULTILINE_DOUBLE, MULTILINE_SINGLE, quote('`', { multiline: true })],
  regexWords: words('if elsif unless when while until and or not return'),
  spacedRegex: true,
  suffixes: '?!',
  heredoc: scriptHeredoc,
  special: rubyToken,
});

const lexLua = codeLexer({
  keywords: 'and break do else elseif end for function goto if in local not or repeat return then until while',
  constants: 'true false nil',
  lineComments: ['--'],
  blockComments: [],
  special: luaLongBracket,
});

const lexR = codeLexer({
  keywords: 'if else repeat while function for next break in return library require source',
  constants: 'TRUE FALSE NULL NA NA_integer_ NA_real_ NA_character_ Inf NaN T F',
  lineComments: ['#'],
  blockComments: [],
  quotes: [MULTILINE_DOUBLE, MULTILINE_SINGLE, quote('`', { kind: 'plain' })],
  wordExtras: '.',
  capitals: false,
  special: rInfix,
});

const lexPerl = codeLexer({
  keywords:
    'my our local sub if elsif else unless while until for foreach do last next redo return use no package require ' +
    'print printf say die warn and or not xor eq ne lt gt le ge cmp chomp chop defined undef exists delete push pop ' +
    'shift unshift splice keys values each scalar wantarray ref bless open close',
  constants: '__FILE__ __LINE__ __PACKAGE__',
  lineComments: ['#'],
  blockComments: [],
  quotes: [MULTILINE_DOUBLE, MULTILINE_SINGLE],
  regexWords: words('if unless and or not split grep map return'),
  heredoc: scriptHeredoc,
  special: either(perlToken, perlQuoted),
});

const lexPowershell = codeLexer({
  keywords:
    'begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for ' +
    'foreach from function hidden if in param process return static switch throw trap try until using var while',
  constants: '',
  ignoreCase: true,
  lineComments: ['#'],
  blockComments: [{ open: '<#', close: '#>', nests: false }],
  // Its strings run over lines, and in double quotes a backtick takes the next character with it.
  quotes: [
    quote('"', { escape: '`', doubles: true, multiline: true }),
    quote("'", { escape: '', doubles: true, multiline: true }),
  ],
  capitals: false,
  special: powershellToken,
});

const SQL: SyntaxOptions = {
  keywords:
    'add all alter analyze and any as asc auto_increment begin between by cascade case check column commit ' +
    'constraint create cross current_date current_time current_timestamp database declare default delete desc ' +
    'distinct do drop else elsif end except exec execute exists explain fetch for foreign from full function grant ' +
    'group having if ilike in index inner insert intersect into is join key language left like limit loop ' +
    'materialized natural not offset on or order outer over partition primary procedure references replace ' +
    'returning returns revoke right rollback row rows schema select sequence set table temporary then to ' +
    'transaction trigger truncate type union unique update use using values view when where while window with',
  types:
    'bigint bigserial binary bit blob bool boolean bytea char character clob date datetime decimal double float ' +
    'int integer interval json jsonb money nchar numeric nvarchar real serial smallint text time timestamp ' +
    'timestamptz tinyint uuid varbinary varchar xml',
  ignoreCase: true,
  lineComments: ['--'],
  quotes: [{ ...DOUBLED_SINGLE, multiline: true }, DOUBLED_DOUBLE, quote('`', { kind: 'plain' })],
  capitals: false,
  special: sqlToken,
};

/** SQL as the standard writes it: in a string a backslash is a character like any other. */
const lexSql = codeLexer(SQL);

/** MySQL, where a backslash takes the next character of a string with it, and `#` starts a comment as `--` does. */
const lexMysql = codeLexer({
  ...SQL,
  lineComments: ['--', '#'],
  quotes: [BACKSLASHED_SINGLE, quote('"', { doubles: true }), quote('`', { kind: 'plain' })],
});

const lexMatlab = codeLexer({
  keywords:
    'arguments break case catch classdef continue else elseif end enumeration events for function global if ' +
    'methods otherwise parfor persistent properties return spmd switch try while',
  constants: 'true false pi Inf NaN eps',
  lineComments: ['%', '#'],
  blockComments: [],
  quotes: [DOUBLED_DOUBLE],
  capitals: false,
  special: matlabToken,
});

const lexJulia = codeLexer({
  keywords:
    'abstract baremodule begin break catch const continue do else elseif end export finally for function global if ' +
    'import in isa let local macro module mutable primitive quote return struct try type using where while',
  constants: 'true false nothing missing Inf NaN pi',
  lineComments: ['#'],
  blockComments: [{ open: '#=', close: '=#', nests: true }],
  quotes: [TRIPLE_DOUBLE, MULTILINE_DOUBLE, quote('`')],
  annotations: 'meta',
  bang: '(',
  special: juliaToken,
});

// ------------------------------------------------------------------- shells

const SHELL_KEYWORDS = words(
  'if then else elif fi for while until do done case esac in function select time coproc echo cd export local ' +
    'return exit source alias unalias set unset shift read readonly declare typeset printf test eval exec trap wait ' +
    'kill pwd pushd popd let break continue',
);
/** The words after which a command comes, or the name of one. */
const SHELL_OPENERS = words('if then else elif while until do time coproc exec eval function');
/** The words after which names are given values. */
const SHELL_DECLARERS = words('export local readonly declare typeset alias');
const DOCKER_INSTRUCTIONS = words(
  'FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL ' +
    'HEALTHCHECK SHELL',
);
/** The instructions that take a command. */
const DOCKER_OPENERS = words('RUN CMD ENTRYPOINT ONBUILD HEALTHCHECK');
const DOCKER_DECLARERS = words('ENV ARG LABEL');
/** What ends a word, besides blanks: quotes, and the characters that mean something to the shell. */
const SHELL_BREAKS = '|&;()<>"\'`$\\';
const BRACKET_WORDS = words('{ } [ ] [[ ]]');

/**
 * Where the variable that the dollar sign at `at` starts ends: `$NAME`,
 * `${NAME:-default}`, `$1`, `$@`. Just past the dollar sign if it starts none.
 */
function shellVariableEnd(code: string, at: number): number {
  const next = code[at + 1];
  if (next === '{') return referenceEnd(code, at + 1);
  if (isLetter(next) || next === '_') {
    let end = at + 2;
    while (isLetter(code[end]) || isDigit(code[end]) || code[end] === '_') end++;
    return end;
  }
  return isDigit(next) || among(next, '@*#?$!-') ? at + 2 : at + 1;
}

/** Whether `word` is a name that can be given a value. */
function isShellName(word: string): boolean {
  if (!isLetter(word[0]) && word[0] !== '_') return false;
  for (let at = 1; at < word.length; at++) {
    if (!isLetter(word[at]) && !isDigit(word[at]) && word[at] !== '_') return false;
  }
  return true;
}

/** Past the word that starts at `at`: up to a blank, a quote, or a character that means something to the shell. */
function shellWordEnd(code: string, at: number): number {
  let end = at;
  while (end < code.length && !isBlank(code[end]) && !among(code[end], SHELL_BREAKS)) end++;
  return end;
}

/** The number of a file descriptor, as a redirection may have one before it: the `2` of `2>&1`. */
const DESCRIPTOR = /^\d+$/;

/** Brackets or backticks that are open around the code being read. */
interface Enclosure {
  /** What closes it: a bracket or a backtick. */
  closer: string;
  /** It holds arithmetic, where words name no commands and `<<` shifts. */
  arithmetic: boolean;
  /** The command that was being read when it opened, and whether names were given values there. */
  opener: string;
  declares: boolean;
}

/**
 * A lexer for shell scripts. With `dockerfile`, the word that starts a line
 * is an instruction, and what follows it is read as a shell command where
 * the instruction takes one.
 */
function shellLexer(dockerfile: boolean): Lexer {
  return (code, emit) => {
    let at = 0;
    /** The next word names a command. */
    let command = true;
    /** Names may be given values here, as after `export`. */
    let declares = false;
    let leads = true;
    /** The command or instruction being read, which tells what `in` and `AS` mean after it: `for`, `case`, `FROM`. */
    let opener = '';
    /** The patterns of a `case` are being read: up to the `)` that ends them, words name no command. */
    let patterns = false;
    /** The line that ends the here-document announced on this line, and whether tabs may come before it. */
    let heredoc: { mark: string; indented: boolean } | null = null;
    /** What is open around the code being read, the innermost last. */
    const enclosures: Enclosure[] = [];

    const inArithmetic = (): boolean => enclosures.length > 0 && enclosures[enclosures.length - 1].arithmetic;

    /** Opens `count` enclosures that `closer` closes, around arithmetic or around commands. */
    const enter = (closer: string, arithmetic: boolean, count = 1): void => {
      for (let index = 0; index < count; index++) enclosures.push({ closer, arithmetic, opener, declares });
      command = !arithmetic;
      declares = false;
    };

    /**
     * Closes the innermost enclosure, if `closer` is what closes it, and goes
     * on with the command around it: what follows is one more of its words.
     */
    const leave = (closer: string): boolean => {
      const innermost = enclosures[enclosures.length - 1];
      if (innermost?.closer !== closer) return false;
      enclosures.pop();
      ({ opener, declares } = innermost);
      command = false;
      return true;
    };

    /** Reads the string in double quotes that opens at `at`. Variables keep their colour inside it. */
    const doubleQuoted = (): void => {
      let end = at + 1;
      while (end < code.length && code[end] !== '"') {
        const variable = code[end] === '$' ? shellVariableEnd(code, end) : end + 1;
        if (code[end] === '\\') end += 2;
        else if (variable > end + 1) {
          emit('string', end);
          emit('variable', variable);
          end = variable;
        } else end++;
      }
      at = Math.min(end + 1, code.length);
      emit('string', at);
    };

    /** Reads the lines of a here-document as text, up to the line that ends it. */
    const heredocBody = (mark: string, indented: boolean): void => {
      let line = at;
      while (line < code.length) {
        const end = lineEnd(code, line);
        let start = line;
        while (indented && code[start] === '\t') start++;
        const stop = code[end - 1] === '\r' ? end - 1 : end;
        if (stop - start === mark.length && code.startsWith(mark, start)) {
          emit('string', line);
          emit('plain', end);
          at = end;
          return;
        }
        line = end + 1;
      }
      at = code.length;
      emit('string', at);
    };

    while (at < code.length) {
      const char = code[at];
      const next = code[at + 1];

      if (char === '\n') {
        emit('plain', ++at);
        if (heredoc) heredocBody(heredoc.mark, heredoc.indented);
        heredoc = null;
        command = !inArithmetic();
        declares = false;
        leads = true;
        opener = '';
      } else if (isBlank(char)) emit('plain', ++at);
      else if (char === '\\') {
        at = Math.min(at + 2, code.length);
        emit('plain', at);
      } else if (char === '#' && (at === 0 || isBlank(code[at - 1]) || among(code[at - 1], ';|&(){}`'))) {
        const shebang = at === 0 && next === '!';
        at = lineEnd(code, at);
        emit(shebang ? 'meta' : 'comment', at);
      } else if (char === "'") {
        at = closedBy(code, at + 1, "'");
        emit('string', at);
        command = false;
      } else if (char === '"') {
        doubleQuoted();
        command = false;
      } else if (char === '$' && next === "'") {
        at = quotedEnd(code, at + 2, MULTILINE_SINGLE);
        emit('string', at);
        command = false;
      } else if (char === '$' && next === '(') {
        // `$(…)` holds commands, `$((…))` arithmetic.
        const arithmetic = code[at + 2] === '(';
        enter(')', arithmetic, arithmetic ? 2 : 1);
        at += arithmetic ? 3 : 2;
        emit('punctuation', at);
      } else if (char === '$') {
        const end = shellVariableEnd(code, at);
        emit(end > at + 1 ? 'variable' : 'plain', end);
        at = end;
        command = false;
      } else if (char === '(' && patterns) emit('punctuation', ++at);
      else if (char === '(') {
        // Two brackets hold arithmetic where a command may start, and after `for`.
        const nested = inArithmetic();
        const doubled = !nested && next === '(' && (command || opener === 'for');
        enter(')', nested || doubled, doubled ? 2 : 1);
        at += doubled ? 2 : 1;
        emit('punctuation', at);
      } else if (char === ')') {
        // It ends the patterns of a `case`, where they are being read or where it closes nothing: a command follows.
        if (patterns || !leave(')')) {
          command = true;
          declares = false;
        }
        patterns = false;
        emit('punctuation', ++at);
      } else if (char === '`') {
        if (!leave('`')) enter('`', false);
        emit('punctuation', ++at);
      } else if (code.startsWith('<<<', at) && !inArithmetic()) {
        // A here-string: the word after it is given to the command to read.
        at += 3;
        emit('operator', at);
      } else if (char === '<' && next === '<' && !inArithmetic()) {
        const indented = code[at + 2] === '-';
        at += indented ? 3 : 2;
        emit('operator', at);
        const start = spacesEnd(code, at);
        const name = among(code[start], '"\'') ? start + 1 : code[start] === '\\' ? start + 1 : start;
        const mark = code.slice(name, wordEnd(code, name));
        if (isShellName(mark)) heredoc = { mark, indented };
        // The mark names no command, any more than the file of a redirection does.
        at = shellWordEnd(code, start);
        emit('plain', at);
      } else if (!inArithmetic() && (among(char, '<>') || (char === '&' && next === '>'))) {
        // A redirection: `>`, `>>`, `<`, `>&`, `<&`, `>|`, `<>`, `&>`, `&>>`.
        let end = at + 1;
        while (code[end] === '>' && end - at < 3) end++;
        if (char !== '&' && among(code[end], '&|')) end++;
        emit('operator', end);
        // Where it goes names no command: a file, or the number of a descriptor.
        const start = spacesEnd(code, end);
        const stop = shellWordEnd(code, start);
        emit('plain', start);
        if (stop > start) emit(isNumber(code.slice(start, stop)) ? 'number' : 'plain', stop);
        at = stop;
      } else if (among(char, '|&;')) {
        emit(char === ';' ? 'punctuation' : 'operator', ++at);
        command = !inArithmetic();
        declares = false;
        // `;;` and `;&` end the commands of a `case`: its next patterns follow.
        if (char !== '|' && code[at - 2] === ';' && code[at - 3] !== '\\' && !inArithmetic()) patterns = true;
      } else if (among(char, '<>=!')) emit('operator', ++at);
      else {
        let end = shellWordEnd(code, at + 1);
        const word = code.slice(at, end);
        const equals = word.indexOf('=');
        const added = word[equals - 1] === '+' ? 1 : 0;
        const nested = opener === 'ONBUILD' || opener === 'HEALTHCHECK';
        const instruction = dockerfile && command && (leads || nested) && DOCKER_INSTRUCTIONS.has(word.toUpperCase());

        if (patterns && word !== 'esac') emit('plain', end);
        else if (among(code[end], '<>') && DESCRIPTOR.test(word)) emit('number', end);
        else if (instruction) {
          opener = word.toUpperCase();
          emit('keyword', end);
          command = DOCKER_OPENERS.has(opener);
          declares = DOCKER_DECLARERS.has(opener);
        } else if (BRACKET_WORDS.has(word)) {
          // Brackets that stand alone group commands or test something; inside a word they are part of a pattern.
          emit('punctuation', end);
          command = word === '{';
        } else if ((command || declares) && equals > 0 && isShellName(word.slice(0, equals - added))) {
          emit('variable', at + equals - added);
          emit('operator', at + equals + 1);
          emit(isNumber(word.slice(equals + 1)) ? 'number' : 'plain', end);
          if (code[end] === '(' && end === at + equals + 1) {
            // The list that an array is given: its words are values, not commands.
            emit('punctuation', ++end);
            enter(')', false);
            command = false;
          }
        } else if (command && word[0] !== '-' && equals < 0) {
          command = SHELL_OPENERS.has(word);
          declares = SHELL_DECLARERS.has(word);
          opener = word;
          if (word === 'esac') patterns = false;
          const literal = word === 'true' || word === 'false';
          emit(SHELL_KEYWORDS.has(word) ? 'keyword' : literal ? 'constant' : 'function', end);
        } else if (word === 'in' && (opener === 'for' || opener === 'case' || opener === 'select')) {
          emit('keyword', end);
          command = opener === 'case';
          patterns = opener === 'case';
        } else if (opener === 'FROM' && word.toUpperCase() === 'AS') emit('keyword', end);
        else emit(isNumber(word) ? 'number' : 'plain', end);
        at = end;
        leads = false;
      }
    }
  };
}

/**
 * A lexer for a terminal session: the lines that start with a `$ ` prompt
 * hold commands, and those a backslash joins to them; every other line is
 * what the commands printed, and stays plain.
 */
function sessionLexer(commands: Lexer): Lexer {
  return (code, emit) => {
    for (let at = 0; at < code.length; ) {
      let end = lineEnd(code, at);
      if (code.startsWith('$ ', at)) {
        const joined = (): boolean => code[code[end - 1] === '\r' ? end - 2 : end - 1] === '\\';
        while (end < code.length && joined()) end = lineEnd(code, end + 1);
        emit('plain', at);
        emit('meta', at + 1);
        lexWithin(commands, code, at + 1, end, emit);
      } else emit('plain', end);
      at = end + 1;
    }
  };
}

const lexShell = shellLexer(false);

// ---------------------------------------------------------------------- data

/** Reports `from` to `to` as `kind`, and what lies before it as plain. */
function report(emit: Emit, kind: TokenKind, from: number, to: number): void {
  emit('plain', from);
  emit(kind, to);
}

/** Whether what ends at `end` is the key of a pair: a colon follows it. */
function isKey(code: string, end: number): boolean {
  let next = end;
  while (isBlank(code[next])) next++;
  return code[next] === ':';
}

/** The kind of a value written without quotes: a number, one of `constants`, or plain text. */
function scalarKind(text: string, constants: ReadonlySet<string>): TokenKind {
  if (isNumber(text)) return 'number';
  return text.length <= 8 && constants.has(text.toLowerCase()) ? 'constant' : 'plain';
}

/** Where the comment starts that follows a value on its line: at a `#` or `;` after a blank. `end` without one. */
function trailingComment(code: string, from: number, end: number, marks: string): number {
  let at = from;
  while (at < end && !(among(code[at], marks) && (at === 0 || isBlank(code[at - 1])))) at++;
  return at;
}

/** `to` moved back over the blanks before it, but not before `from`. */
function trimmedEnd(code: string, from: number, to: number): number {
  let end = to;
  while (end > from && isBlank(code[end - 1])) end--;
  return end;
}

const JSON_CONSTANTS = words('true false null Infinity NaN undefined');

/** JSON, with the comments, single quotes and bare keys that JSONC and JSON5 add. */
const lexJson: Lexer = (code, emit) => {
  let at = 0;
  while (at < code.length) {
    const char = code[at];
    const digits = among(char, '+-') ? at + 1 : at;
    if (char === '"' || char === "'") {
      at = quotedEnd(code, at + 1, char === '"' ? DOUBLE : SINGLE);
      emit(isKey(code, at) ? 'property' : 'string', at);
    } else if (char === '/' && (code[at + 1] === '/' || code[at + 1] === '*')) {
      at = code[at + 1] === '/' ? lineEnd(code, at) : closedBy(code, at + 2, '*/');
      emit('comment', at);
    } else if (isDigit(code[digits]) || (code[digits] === '.' && isDigit(code[digits + 1]))) {
      at = numberEnd(code, digits);
      emit('number', at);
    } else if (isWordStart(char) || char === '$') {
      const end = wordEnd(code, at + 1);
      const constant = JSON_CONSTANTS.has(code.slice(at, end));
      emit(constant ? 'constant' : isKey(code, end) ? 'property' : 'plain', end);
      at = end;
    } else emit(among(char, '{}[],:') ? 'punctuation' : 'plain', ++at);
  }
};

const YAML_CONSTANTS = words('true false yes no on off null ~');

/** The index of the colon that ends the key starting at `from`, on the line that ends at `end`; -1 without a key. */
function yamlKeyColon(code: string, from: number, end: number): number {
  const char = code[from];
  const ends = (colon: number): boolean => code[colon] === ':' && (colon + 1 >= end || isBlank(code[colon + 1]));
  if (char === '"' || char === "'") {
    const colon = spacesEnd(code, quotedEnd(code, from + 1, char === '"' ? DOUBLE : DOUBLED_SINGLE));
    return colon < end && ends(colon) ? colon : -1;
  }
  if (among(char, '[]{}#&*!|>%@`,')) return -1;
  for (let colon = from; colon < end; colon++) {
    if (ends(colon)) return colon > from ? colon : -1;
    if (code[colon] === '#' && isBlank(code[colon - 1])) return -1;
  }
  return -1;
}

const lexYaml: Lexer = (code, emit) => {
  /** How many flow collections (`[…]`, `{…}`) are open. */
  let flowDepth = 0;
  /** The column that the lines of the block of text being read are indented beyond, or -1 outside one. */
  let blockColumn = -1;

  /** Reads what follows the key or the list marker of a line, which started in `column`: `from` up to `end`. */
  const value = (from: number, end: number, column: number): void => {
    let at = from;
    while (at < end) {
      const char = code[at];
      const inFlow = flowDepth > 0;
      const pairs = (colon: number): boolean => code[colon] === ':' && (colon + 1 >= end || isBlank(code[colon + 1]));
      if (isBlank(char)) at++;
      else if (char === '#' && (at === 0 || isBlank(code[at - 1]))) {
        report(emit, 'comment', at, end);
        return;
      } else if (among(char, '[{') || (inFlow && (among(char, ']},') || pairs(at)))) {
        if (among(char, '[{')) flowDepth++;
        else if (among(char, ']}')) flowDepth--;
        report(emit, 'punctuation', at, ++at);
      } else if (char === '"' || char === "'") {
        const stop = Math.min(quotedEnd(code, at + 1, char === '"' ? DOUBLE : DOUBLED_SINGLE), end);
        report(emit, inFlow && code[spacesEnd(code, stop)] === ':' ? 'property' : 'string', at, stop);
        at = stop;
      } else if (among(char, '&*!')) {
        // An anchor, an alias or a tag. In a flow collection it ends where an item does.
        let stop = at + 1;
        while (stop < end && !isBlank(code[stop]) && !(inFlow && among(code[stop], ',]}'))) stop++;
        report(emit, 'meta', at, stop);
        at = stop;
      } else {
        // `|` and `>`, alone but for their modifiers, start a block of text on the lines below.
        let stop = at + 1;
        while (among(code[stop], '+-0123456789')) stop++;
        const rest = spacesEnd(code, stop);
        if (!inFlow && among(char, '|>') && (rest >= end || code[rest] === '#' || code[rest] === '\r')) {
          report(emit, 'operator', at, stop);
          blockColumn = column;
          at = stop;
          continue;
        }
        const closes = (index: number): boolean => among(code[index], ',]}') || pairs(index);
        stop = at + 1;
        while (stop < end && !(code[stop] === '#' && isBlank(code[stop - 1])) && !(inFlow && closes(stop))) stop++;
        stop = trimmedEnd(code, at, stop);
        const key = inFlow && code[spacesEnd(code, stop)] === ':';
        report(emit, key ? 'property' : scalarKind(code.slice(at, stop), YAML_CONSTANTS), at, stop);
        at = stop;
      }
    }
  };

  for (let start = 0; start < code.length; ) {
    const end = lineEnd(code, start);
    const first = spacesEnd(code, start);
    let at = first;
    let column = first - start;
    if (blockColumn >= 0 && (first >= end || code[first] === '\r' || column > blockColumn)) {
      report(emit, 'string', first, end);
      start = end + 1;
      continue;
    }
    blockColumn = -1;
    if (flowDepth === 0) {
      const marker = column === 0 && (code.startsWith('---', at) || code.startsWith('...', at));
      if (marker && (at + 3 >= end || isBlank(code[at + 3]))) {
        report(emit, 'meta', at, at + 3);
        at += 3;
      } else if (column === 0 && code[at] === '%') {
        report(emit, 'meta', at, end);
        at = end;
      }
      while (among(code[at], '-?') && (at + 1 >= end || isBlank(code[at + 1]))) {
        report(emit, 'punctuation', at, at + 1);
        at = spacesEnd(code, at + 1);
      }
      const colon = yamlKeyColon(code, at, end);
      if (colon >= 0) {
        column = at - start;
        report(emit, 'property', at, trimmedEnd(code, at, colon));
        report(emit, 'punctuation', colon, colon + 1);
        at = colon + 1;
      }
    }
    value(at, end, column);
    start = end + 1;
  }
};

const TOML_QUOTES = [
  TRIPLE_DOUBLE,
  quote("'''", { escape: '', multiline: true }),
  DOUBLE,
  quote("'", { escape: '' }),
];
const TOML_NUMBER = /^[-+]?(?:\d|inf$|nan$)/;

/** Whether what ends at `end` is a key, or a part of one: an equals sign or a dot follows it. */
function isTomlKey(code: string, end: number): boolean {
  return among(code[spacesEnd(code, end)], '=.');
}

const lexToml: Lexer = (code, emit) => {
  let at = 0;
  let leads = true;
  /** How many arrays and inline tables are open. */
  let depth = 0;
  while (at < code.length) {
    const char = code[at];
    if (isBlank(char)) {
      if (char === '\n') leads = true;
      emit('plain', ++at);
      continue;
    }
    if (char === '#') {
      at = lineEnd(code, at);
      emit('comment', at);
      continue;
    }
    if (char === '[' && leads && depth === 0) {
      // A table header runs to the last bracket on its line.
      let close = at;
      for (let index = at; index < code.length && !among(code[index], '\n#'); index++) {
        if (code[index] === ']') close = index;
      }
      at = close + 1;
      emit('heading', at);
      leads = false;
      continue;
    }
    leads = false;
    const quoted = stringEnd(code, at, TOML_QUOTES);
    if (quoted >= 0) {
      emit(isTomlKey(code, quoted) ? 'property' : 'string', quoted);
      at = quoted;
      continue;
    }
    if (among(char, '[{')) depth++;
    else if (among(char, ']}') && depth > 0) depth--;
    let end = at;
    while (isWordChar(code[end]) || among(code[end], '+-:.')) end++;
    if (end === at) {
      emit(among(char, '[]{},') ? 'punctuation' : char === '=' ? 'operator' : 'plain', ++at);
      continue;
    }
    const word = code.slice(at, end);
    const literal = word === 'true' || word === 'false';
    // `site."a.b"`: a dot before a quote joins the parts of a key.
    const key = isTomlKey(code, end) || (code[end - 1] === '.' && among(code[end], '"\''));
    emit(key ? 'property' : literal ? 'constant' : TOML_NUMBER.test(word) ? 'number' : 'plain', end);
    at = end;
  }
};

const INI_CONSTANTS = words('true false yes no on off null none');

/** Reads one line of an INI file or of a file of `KEY=value` pairs: `first`, where its text starts, up to `end`. */
function iniLine(code: string, first: number, end: number, emit: Emit): void {
  if (first >= end) return;
  if (among(code[first], '#;')) return report(emit, 'comment', first, end);
  if (code[first] === '[') {
    let close = first;
    for (let index = first; index < end; index++) if (code[index] === ']') close = index;
    report(emit, 'heading', first, close + 1);
    return report(emit, 'comment', trailingComment(code, close + 1, end, '#;'), end);
  }
  const exported = code.startsWith('export ', first);
  if (exported) report(emit, 'keyword', first, first + 6);
  const key = exported ? spacesEnd(code, first + 6) : first;
  let separator = key;
  while (separator < end && code[separator] !== '=' && code[separator] !== ':') separator++;
  const keyEnd = trimmedEnd(code, key, separator);
  let spaced = false;
  for (let index = key; index < keyEnd; index++) if (isBlank(code[index])) spaced = true;
  // `listen 127.0.0.1:80` is no pair: a key that ends in a colon is one word.
  if (separator >= end || keyEnd === key || (code[separator] === ':' && spaced)) return;
  report(emit, 'property', key, keyEnd);
  report(emit, 'operator', separator, separator + 1);

  const from = spacesEnd(code, separator + 1);
  if (among(code[from], '"\'')) {
    const stop = Math.min(quotedEnd(code, from + 1, code[from] === '"' ? DOUBLE : SINGLE), end);
    report(emit, 'string', from, stop);
    return report(emit, 'comment', trailingComment(code, stop, end, '#;'), end);
  }
  const comment = trailingComment(code, from, end, '#;');
  const stop = trimmedEnd(code, from, comment);
  report(emit, scalarKind(code.slice(from, stop), INI_CONSTANTS), from, stop);
  report(emit, 'comment', comment, end);
}

const lexIni: Lexer = (code, emit) => {
  for (let start = 0; start < code.length; ) {
    const end = lineEnd(code, start);
    iniLine(code, spacesEnd(code, start), end, emit);
    start = end + 1;
  }
};

// -------------------------------------------------------------------- markup

/** Past the name that starts at `at`, which in style sheets may hold dashes: `font-size`, `--accent`. */
function cssNameEnd(code: string, at: number): number {
  let end = at;
  while (isWordChar(code[end]) || code[end] === '-') end++;
  return end;
}

/** Whether `from` to `to` holds the digits of a colour: three, four, six or eight of them, in hexadecimal. */
function isHexColour(code: string, from: number, to: number): boolean {
  if (![3, 4, 6, 8].includes(to - from)) return false;
  for (let at = from; at < to; at++) if (!isDigit(code[at]) && !among(code[at].toLowerCase(), 'abcdef')) return false;
  return true;
}

/** Whether a colon follows the name that ends at `end`, and no second one, as in `a::before`. */
function isBeforeColon(code: string, end: number): boolean {
  const colon = spacesEnd(code, end);
  return code[colon] === ':' && code[colon + 1] !== ':';
}

/** A token that is held back: its kind in a declaration, its kind in a selector, and where it ends. */
interface HeldToken {
  kind: TokenKind;
  inSelector: TokenKind;
  end: number;
}

/** Style sheets: CSS, and what SCSS, Sass and Less add to it. */
const lexCss: Lexer = (code, emit) => {
  let at = 0;
  /** Between the colon of a declaration and its end, where `#fff` is a colour and not a selector. */
  let inValue = false;
  /** The next name starts a statement. */
  let starts = true;
  let parens = 0;
  /** How many braces are open that hold a value put into the text (`#{…}`, `@{…}`), and no block. */
  let holes = 0;
  let before = '';
  /**
   * The tokens of the statement being read, from its first name on, while it
   * is not known what that name is: the property of a declaration
   * (`color: red;`) or the start of a selector (`a:hover {`). A colon follows
   * it either way, and only what ends the statement tells. Until then the
   * tokens are read as those of a declaration and held back, so that the code
   * is read once however long the statement is. Null when nothing is in doubt.
   */
  let held: HeldToken[] | null = null;
  /** The line of the statement in doubt has ended: a block that opens next makes it a selector. */
  let lineEnded = false;

  /** Reports a token, or holds it back with the kind it has if its statement turns out to be a selector. */
  const put = (kind: TokenKind, end: number, inSelector = kind): void => {
    if (held) held.push({ kind, inSelector, end });
    else emit(kind, end);
  };

  /** Reports the tokens held back, now that their statement is known for a declaration or for a selector. */
  const settle = (declaration: boolean): void => {
    for (const token of held ?? []) emit(declaration ? token.kind : token.inSelector, token.end);
    held = null;
    lineEnded = false;
  };

  const take = (kind: TokenKind, end: number, inSelector = kind): void => {
    put(kind, end, inSelector);
    before = code[end - 1];
    starts = false;
    at = end;
  };

  while (at < code.length) {
    const char = code[at];
    const next = code[at + 1];
    const first = starts;
    const digits = among(char, '+-') ? at + 1 : at;

    if (isBlank(char)) {
      if (char === '\n' && parens === 0 && before !== ',' && before !== ':') {
        inValue = false;
        starts = true;
        lineEnded = held !== null;
      }
      put('plain', ++at);
      continue;
    }
    if (char === '/' && (next === '*' || (next === '/' && before !== ':'))) {
      at = next === '*' ? closedBy(code, at + 2, '*/') : lineEnd(code, at);
      put('comment', at);
      continue;
    }
    if (lineEnded) settle(char !== '{');

    if (char === '"' || char === "'") take('string', quotedEnd(code, at + 1, char === '"' ? DOUBLE : SINGLE));
    else if (among(char, '#@') && next === '{') {
      holes++;
      take('punctuation', at + 2);
    } else if (holes > 0 && among(char, '{}')) {
      holes += char === '{' ? 1 : -1;
      take('punctuation', at + 1);
    } else if (among(char, '{};')) {
      settle(char !== '{');
      take('punctuation', at + 1);
      inValue = false;
      starts = true;
      if (char !== ';') parens = 0;
    } else if (char === '(' || char === ')') {
      parens = Math.max(0, parens + (char === '(' ? 1 : -1));
      take('punctuation', at + 1);
    } else if (char === ':' || char === ',') take('punctuation', at + 1);
    else if (char === '@' && (isWordStart(next) || next === '-')) {
      // At the start of a statement it is a rule (`@media`); in a value, or before a colon, a variable of Less.
      const end = cssNameEnd(code, at + 1);
      const variable = code[end] === ':' || parens > 0;
      take(variable || inValue ? 'variable' : 'keyword', end, variable ? 'variable' : 'keyword');
      if (variable && first) inValue = true;
    } else if (char === '$' && isWordStart(next)) {
      take('variable', cssNameEnd(code, at + 1));
      if (first) inValue = true;
    } else if (char === '!' && isLetter(next)) take('keyword', cssNameEnd(code, at + 1));
    else if (char === '#') {
      const end = cssNameEnd(code, at + 1);
      take(inValue && isHexColour(code, at + 1, end) ? 'number' : 'plain', end, 'plain');
    } else if (isDigit(code[digits]) || (code[digits] === '.' && isDigit(code[digits + 1]))) {
      const end = numberEnd(code, digits);
      take('number', code[end] === '%' ? end + 1 : end);
    } else if (isWordStart(char) || char === '-') {
      const end = cssNameEnd(code, at);
      const name: TokenKind = code.startsWith('--', at) ? 'variable' : 'plain';
      if (code[end] === '(') {
        const unquoted = code.slice(at, end).toLowerCase() === 'url' && !among(code[spacesEnd(code, end + 1)], '"\'');
        take('function', end);
        if (unquoted) {
          // An address without quotes: everything up to the bracket that closes it.
          let stop = end + 1;
          while (stop < code.length && code[stop] !== ')' && code[stop] !== '\n') stop++;
          parens++;
          put('punctuation', end + 1);
          take('string', stop);
        }
      } else if (parens > 0 && code[end] === ':' && isBlank(code[end + 1])) take('property', end);
      else if (parens === 0 && first && isBeforeColon(code, end)) {
        // A declaration or a selector: what ends the statement will tell.
        held = [];
        take('property', end, name);
        inValue = true;
      } else take(name, end);
    } else take(among(char, '>+~*=^|&%/') ? 'operator' : 'plain', at + 1);
  }
  settle(true);
};

const XML_QUOTES = [quote('"', { escape: '', multiline: true }), quote("'", { escape: '', multiline: true })];
const SCRIPT_CLOSE = /<\/script/gi;
const STYLE_CLOSE = /<\/style/gi;

/** The lexer for what a `script` or `style` element holds, going by the text of its opening tag. */
function embeddedLexer(name: string, tag: string): Lexer {
  if (name === 'style') return lexCss;
  const source = tag.toLowerCase();
  if (source.includes('json')) return lexJson;
  const typed = source.includes('lang="ts') || source.includes("lang='ts") || source.includes('typescript');
  return typed ? lexTypescript : lexJavascript;
}

/** XML and HTML. Scripts and style sheets inside are read in their own languages. */
const lexXml: Lexer = (code, emit) => {
  let at = 0;

  /** Reads the tag that opens at `at`, and returns its name if it opens an element that may hold something. */
  const tag = (): string => {
    const closing = code[at + 1] === '/';
    const nameStart = at + (closing ? 2 : 1);
    let nameEnd = nameStart;
    while (isWordChar(code[nameEnd]) || among(code[nameEnd], '-:.')) nameEnd++;
    emit('punctuation', nameStart);
    emit('tag', nameEnd);
    at = nameEnd;
    let afterEquals = false;
    while (at < code.length && code[at] !== '<') {
      const char = code[at];
      const selfClosing = char === '/' && code[at + 1] === '>';
      if (char === '>' || selfClosing) {
        at += selfClosing ? 2 : 1;
        emit('punctuation', at);
        return closing || selfClosing ? '' : code.slice(nameStart, nameEnd).toLowerCase();
      }
      const quoted = stringEnd(code, at, XML_QUOTES);
      if (isBlank(char)) emit('plain', ++at);
      else if (char === '=') emit('operator', ++at);
      else if (quoted >= 0) {
        at = quoted;
        emit('string', at);
      } else {
        // The name of an attribute, or a value without quotes.
        let end = at + 1;
        while (end < code.length && !isBlank(code[end]) && !among(code[end], '=<>"\'')) end++;
        if (code[end - 1] === '/' && code[end] === '>' && end - 1 > at) end--;
        emit(afterEquals ? 'string' : 'attribute', end);
        at = end;
      }
      if (!isBlank(char)) afterEquals = char === '=';
    }
    return '';
  };

  while (at < code.length) {
    const char = code[at];
    const next = code[at + 1];
    if (char === '<' && code.startsWith('<!--', at)) {
      at = closedBy(code, at + 4, '-->');
      emit('comment', at);
    } else if (char === '<' && code.startsWith('<![CDATA[', at)) {
      const close = code.indexOf(']]>', at + 9);
      emit('meta', at + 9);
      emit('plain', close < 0 ? code.length : close);
      at = close < 0 ? code.length : close + 3;
      emit('meta', at);
    } else if (char === '<' && (next === '!' || next === '?')) {
      at = closedBy(code, at + 2, next === '?' ? '?>' : '>');
      emit('meta', at);
    } else if (char === '<' && (isWordStart(next) || (next === '/' && isWordStart(code[at + 2])))) {
      const start = at;
      const name = tag();
      const close = name === 'script' ? SCRIPT_CLOSE : name === 'style' ? STYLE_CLOSE : null;
      if (close) {
        close.lastIndex = at;
        const end = close.exec(code)?.index ?? code.length;
        lexWithin(embeddedLexer(name, code.slice(start, at)), code, at, end, emit);
        at = end;
      }
    } else if (char === '&') {
      // An entity: `&amp;`, `&#x20;`.
      let end = at + 1;
      while (end - at < 32 && (isLetter(code[end]) || isDigit(code[end]) || code[end] === '#')) end++;
      const entity = code[end] === ';' && end > at + 1;
      at = entity ? end + 1 : at + 1;
      emit(entity ? 'constant' : 'plain', at);
    } else {
      let end = at + 1;
      while (end < code.length && code[end] !== '<' && code[end] !== '&') end++;
      emit('plain', end);
      at = end;
    }
  }
};

/** Where the code span that `count` backticks open ends, read from `from` up to `end`; -1 if nothing closes it. */
function codeSpanEnd(code: string, from: number, count: number, end: number): number {
  let at = from;
  while (at < end) {
    if (code[at] !== '`') {
      at++;
      continue;
    }
    let run = at;
    while (code[run] === '`') run++;
    if (run - at === count) return run;
    at = run;
  }
  return -1;
}

/** Whether `from` to `end` holds nothing but `char`, at least `least` times, and blanks. */
function isRuleOf(code: string, from: number, end: number, char: string, least: number): boolean {
  let count = 0;
  for (let at = from; at < end; at++) {
    if (code[at] === char) count++;
    else if (!isBlank(code[at])) return false;
  }
  return count >= least;
}

/** Markdown: headings, the marks of lists and quotes, rules, code spans and fenced code. Emphasis stays plain. */
const lexMarkdown: Lexer = (code, emit) => {
  /** The mark of the fence that opened the code block being read, and how many of it; none outside one. */
  let fence = '';
  let fenceLength = 0;

  /** Reads a line of text: `first`, where it starts after its indentation, up to `end`. */
  const textLine = (first: number, end: number): void => {
    let at = first;
    while (code[at] === '>') {
      report(emit, 'punctuation', at, at + 1);
      at = spacesEnd(code, at + 1);
    }
    let level = at;
    while (code[level] === '#') level++;
    if (level > at && level - at <= 6 && (level >= end || isBlank(code[level]))) return report(emit, 'heading', at, end);
    if (isRuleOf(code, at, end, '=', 1)) return report(emit, 'heading', at, end);
    if (among(code[at], '-*_') && isRuleOf(code, at, end, code[at], 3)) return report(emit, 'punctuation', at, end);

    let number = at;
    while (isDigit(code[number]) && number - at < 9) number++;
    const bullet = among(code[at], '-*+') ? at + 1 : number > at && among(code[number], '.)') ? number + 1 : -1;
    if (bullet >= 0 && (bullet >= end || isBlank(code[bullet]))) {
      report(emit, 'punctuation', at, bullet);
      at = spacesEnd(code, bullet);
      const box = code[at] === '[' && among(code[at + 1], ' xX') && code[at + 2] === ']';
      if (box && (at + 3 >= end || isBlank(code[at + 3]))) {
        report(emit, 'punctuation', at, at + 3);
        at += 3;
      }
    }

    while (at < end) {
      if (code[at] !== '`') {
        at += code[at] === '\\' ? 2 : 1;
        continue;
      }
      let run = at;
      while (code[run] === '`') run++;
      // No one fences a code span with more than a few backticks; a longer run is not looked into.
      const close = run - at <= 32 ? codeSpanEnd(code, run, run - at, end) : -1;
      if (close >= 0) report(emit, 'string', at, close);
      at = close >= 0 ? close : run;
    }
  };

  for (let start = 0; start < code.length; ) {
    const end = lineEnd(code, start);
    const first = spacesEnd(code, start);
    let run = first;
    while (among(code[first], '`~') && code[run] === code[first]) run++;
    const marks = run - first >= 3 ? run - first : 0;
    if (fence !== '') {
      report(emit, 'string', start, end);
      const closes = code[first] === fence && marks >= fenceLength && isRuleOf(code, run, end, fence, 0);
      if (closes) fence = '';
    } else if (marks > 0) {
      fence = code[first];
      fenceLength = marks;
      report(emit, 'string', start, end);
    } else textLine(first, end);
    start = end + 1;
  }
};

const DIFF_HEADERS = [
  'diff ', 'index ', '+++', '---', '***', '===', 'Index: ', 'new file', 'deleted file', 'old mode', 'new mode',
  'similarity ', 'rename ', 'copy ', 'Binary files', '\\ No newline',
];

/** Patches: every line is of one kind, told by how it starts. */
const lexDiff: Lexer = (code, emit) => {
  for (let start = 0; start < code.length; ) {
    const end = lineEnd(code, start);
    const header = DIFF_HEADERS.some((prefix) => code.startsWith(prefix, start));
    const change = code[start] === '+' ? 'inserted' : code[start] === '-' ? 'deleted' : 'plain';
    emit('plain', start);
    emit(code.startsWith('@@', start) ? 'heading' : header ? 'meta' : change, end);
    start = end + 1;
  }
};

// --------------------------------------------------------------- build files

const MAKE_DIRECTIVES = words(
  'include -include sinclude define endef ifeq ifneq ifdef ifndef else endif export unexport override vpath undefine',
);
/** The directives that an assignment may follow on the same line. */
const MAKE_PREFIXES = words('export unexport override');

/** Where the reference that the dollar sign at `at` starts ends, on the line up to `end`: `$(NAME)`, `$@`, `$$NAME`. */
function makeReferenceEnd(code: string, at: number, end: number): number {
  const next = code[at + 1];
  if (next === '(' || next === '{') return referenceEnd(code, at + 1);
  return next === '$' ? wordEnd(code, at + 2) : Math.min(at + 2, end);
}

const lexMakefile: Lexer = (code, emit) => {
  /**
   * Reads `from` to `to` as text of `kind`, with its comment and the
   * references in it. In plain text, quotes hold strings, in which references
   * keep their colour.
   */
  const text = (from: number, to: number, kind: TokenKind): void => {
    let at = from;
    /** The quote that closes the string being read, or '' outside one. */
    let closer = '';
    while (at < to) {
      const char = code[at];
      const current = closer === '' ? kind : 'string';
      if (char === '$') {
        emit(current, at);
        at = makeReferenceEnd(code, at, to);
        emit('variable', at);
      } else if (closer !== '') {
        at += char === '\\' ? 2 : 1;
        if (char === closer) {
          emit('string', at);
          closer = '';
        }
      } else if (char === '#' && (at === from || isBlank(code[at - 1]))) {
        emit(kind, at);
        emit('comment', to);
        return;
      } else if (kind === 'plain' && among(char, '"\'')) {
        emit(kind, at++);
        closer = char;
      } else at++;
    }
    emit(closer === '' ? kind : 'string', to);
  };

  /** Reads a line that is no recipe: a directive, an assignment or a rule. `first` is where its text starts. */
  const statement = (first: number, end: number): void => {
    let at = first;
    emit('plain', at);
    let word = at;
    while (word < end && !isBlank(code[word]) && !among(code[word], ':=#')) word++;
    const directive = code.slice(at, word);
    if (MAKE_DIRECTIVES.has(directive)) {
      emit('keyword', word);
      if (!MAKE_PREFIXES.has(directive)) return text(word, end, 'plain');
      at = spacesEnd(code, word);
      emit('plain', at);
    }

    // The first `=` or `:` outside a reference tells an assignment from a rule.
    let sign = at;
    while (sign < end && !among(code[sign], ':=#')) {
      sign = code[sign] === '$' ? makeReferenceEnd(code, sign, end) : sign + 1;
    }
    if (sign >= end || code[sign] === '#') return text(at, end, 'plain');
    let signEnd = sign;
    while (code[signEnd] === ':') signEnd++;
    if (code[signEnd] === '=') {
      // `+=`, `?=` and `!=` start one character earlier.
      const signStart = code[sign] === '=' && among(code[sign - 1], '+?!') && sign > at ? sign - 1 : sign;
      emit('variable', trimmedEnd(code, at, signStart));
      emit('plain', signStart);
      emit('operator', signEnd + 1);
      return text(signEnd + 1, end, 'plain');
    }
    const targetsEnd = trimmedEnd(code, at, sign);
    if (code[at] === '.' && isAllCaps(code.slice(at + 1, targetsEnd))) emit('keyword', targetsEnd);
    else text(at, targetsEnd, 'function');
    emit('plain', sign);
    emit('punctuation', signEnd);
    text(signEnd, end, 'plain');
  };

  let continued = false;
  for (let start = 0; start < code.length; ) {
    const end = lineEnd(code, start);
    const first = spacesEnd(code, start);
    emit('plain', start);
    if (continued || code[start] === '\t') text(start, end, 'plain');
    else if (code[first] === '#') report(emit, 'comment', first, end);
    else statement(first, end);
    continued = end > start && code[code[end - 1] === '\r' ? end - 2 : end - 1] === '\\';
    start = end + 1;
  }
};

const CMAKE_FLOW = words(
  'if elseif else endif foreach endforeach while endwhile function endfunction macro endmacro return break ' +
    'continue block endblock',
);

const lexCmake: Lexer = (code, emit) => {
  let at = 0;
  let leads = true;
  while (at < code.length) {
    const char = code[at];
    if (isBlank(char)) {
      if (char === '\n') leads = true;
      emit('plain', ++at);
      continue;
    }
    if (char === '#') {
      const long = longBracketEnd(code, at + 1);
      at = long >= 0 ? long : lineEnd(code, at);
      emit('comment', at);
    } else if (char === '"') {
      at = quotedEnd(code, at + 1, MULTILINE_DOUBLE);
      emit('string', at);
    } else if (char === '(' || char === ')') emit('punctuation', ++at);
    else if (char === '$') {
      // `${NAME}`, `$ENV{NAME}`, `$<TARGET_FILE:name>`.
      let open = at + 1;
      while (isLetter(code[open])) open++;
      const reference = code[open] === '{' || (code[open] === '<' && open === at + 1);
      at = reference ? referenceEnd(code, open) : at + 1;
      emit(reference ? 'variable' : 'plain', at);
    } else {
      let end = at + 1;
      while (end < code.length && !isBlank(code[end]) && !among(code[end], '()#"$')) end++;
      const word = code.slice(at, end);
      const command = leads && code[spacesEnd(code, end)] === '(';
      const flow = CMAKE_FLOW.has(word.toLowerCase());
      const value = isAllCaps(word) ? 'constant' : isNumber(word) ? 'number' : 'plain';
      emit(command ? (flow ? 'keyword' : 'function') : value, end);
      at = end;
    }
    leads = false;
  }
};

/**
 * Where the math that the dollar sign at `at` opens ends: past the next one
 * that no backslash escapes, or the next two for `$$`. -1 if nothing closes
 * it before its paragraph ends at an empty line, or before the environment
 * around it does: then the sign opens no math, as in `$5` and in the prompt
 * of a listing.
 */
function mathEnd(code: string, at: number): number {
  const marks = code[at + 1] === '$' ? 2 : 1;
  /** How many environments have opened inside the math and are not closed yet. */
  let depth = 0;
  for (let end = at + marks; end < code.length; end++) {
    const char = code[end];
    if (char === '$' && (marks === 1 || code[end + 1] === '$')) return end + marks;
    if (char === '%') end = lineEnd(code, end) - 1;
    else if (char === '\n') {
      const next = spacesEnd(code, end + 1);
      if (code[next] === '\n' || (code[next] === '\r' && code[next + 1] === '\n')) return -1;
    } else if (char === '\\') {
      if (code.startsWith('begin{', end + 1)) depth++;
      else if (code.startsWith('end{', end + 1) && --depth < 0) return -1;
      end++;
    }
  }
  return -1;
}

/** The environments that hold text as it is, such as the listing of a program: nothing in them is LaTeX. */
const LATEX_VERBATIM = words('verbatim verbatim* Verbatim lstlisting minted');

const lexLatex: Lexer = (code, emit) => {
  let at = 0;
  while (at < code.length) {
    const char = code[at];
    if (char === '%') {
      at = lineEnd(code, at);
      emit('comment', at);
    } else if (char === '\\' && !isLetter(code[at + 1])) {
      // An escaped character: `\%`, `\\`.
      at = Math.min(at + 2, code.length);
      emit('keyword', at);
    } else if (char === '\\') {
      let end = at + 1;
      while (isLetter(code[end])) end++;
      const name = code.slice(at + 1, end);
      at = code[end] === '*' ? end + 1 : end;
      emit('keyword', at);
      if ((name === 'begin' || name === 'end') && code[at] === '{') {
        // The name of the environment.
        emit('punctuation', ++at);
        const start = at;
        while (isLetter(code[at]) || code[at] === '*') at++;
        emit('type', at);
        const environment = code.slice(start, at);
        if (name === 'begin' && code[at] === '}' && LATEX_VERBATIM.has(environment)) {
          // What it holds is left alone, up to the `\end` of the same name.
          emit('punctuation', ++at);
          const close = code.indexOf(`\\end{${environment}}`, at);
          at = close < 0 ? code.length : close;
          emit('plain', at);
        }
      }
    } else if (char === '$') {
      // Signs that open no math are characters like any other.
      const end = mathEnd(code, at);
      at = end >= 0 ? end : code[at + 1] === '$' ? at + 2 : at + 1;
      emit(end >= 0 ? 'string' : 'plain', at);
    } else if (among(char, '{}[]&_^~')) emit(among(char, '{}[]') ? 'punctuation' : 'operator', ++at);
    else {
      let end = at + 1;
      while (end < code.length && !among(code[end], '%\\${}[]&_^~')) end++;
      emit('plain', end);
      at = end;
    }
  }
};

// ------------------------------------------------------------------ languages

/** A language: the name it is shown under, the tags it is asked for by, and what reads it. */
type Language = readonly [label: string, tags: string, lexer: Lexer];

/** Leaves everything plain. */
const lexPlain: Lexer = () => undefined;

/**
 * Every language, by family. A tag that is a name of its own (`bash`, `html`,
 * `jsonc`) has a row of its own, so that the block is labelled as written.
 */
const LANGUAGES: readonly Language[] = [
  // The C family.
  ['C', 'c h', lexC],
  ['C++', 'cpp c++ cc cxx hpp hxx', lexCpp],
  ['CUDA C++', 'cuda cu', lexCpp],
  ['C#', 'csharp cs c#', lexCsharp],
  ['Java', 'java', lexJava],
  ['Kotlin', 'kotlin kt kts', lexKotlin],
  ['Scala', 'scala', lexScala],
  ['Swift', 'swift', lexSwift],
  ['Go', 'go golang', lexGo],
  ['Rust', 'rust rs', lexRust],
  ['JavaScript', 'javascript js mjs cjs node', lexJavascript],
  ['JSX', 'jsx', lexJavascript],
  ['TypeScript', 'typescript ts', lexTypescript],
  ['TSX', 'tsx', lexTypescript],
  ['PHP', 'php', lexPhp],
  ['Dart', 'dart', lexDart],
  ['Zig', 'zig', lexZig],
  ['GLSL', 'glsl shader', lexShader],
  ['HLSL', 'hlsl', lexShader],
  ['WGSL', 'wgsl', lexShader],
  ['Objective-C', 'objective-c objc m', lexObjectiveC],
  ['Protobuf', 'protobuf proto', lexProtobuf],
  ['GraphQL', 'graphql gql', lexGraphql],
  // Scripting.
  ['Python', 'python py python3', lexPython],
  ['Ruby', 'ruby rb', lexRuby],
  ['Lua', 'lua', lexLua],
  ['R', 'r', lexR],
  ['Perl', 'perl pl', lexPerl],
  ['Shell', 'shell sh', lexShell],
  ['Bash', 'bash', lexShell],
  ['Zsh', 'zsh', lexShell],
  ['Console', 'console shell-session', sessionLexer(lexShell)],
  ['PowerShell', 'powershell ps1 pwsh', lexPowershell],
  ['SQL', 'sql', lexSql],
  ['MySQL', 'mysql', lexMysql],
  ['PostgreSQL', 'postgres postgresql', lexSql],
  ['SQLite', 'sqlite', lexSql],
  ['PL/SQL', 'plsql', lexSql],
  ['MATLAB', 'matlab', lexMatlab],
  ['Octave', 'octave', lexMatlab],
  ['Julia', 'julia jl', lexJulia],
  // Data and markup.
  ['JSON', 'json', lexJson],
  ['JSONC', 'jsonc', lexJson],
  ['JSON5', 'json5', lexJson],
  ['YAML', 'yaml yml', lexYaml],
  ['TOML', 'toml', lexToml],
  ['INI', 'ini', lexIni],
  ['Config', 'conf cfg', lexIni],
  ['Properties', 'properties', lexIni],
  ['Dotenv', 'env dotenv', lexIni],
  ['XML', 'xml', lexXml],
  ['HTML', 'html htm', lexXml],
  ['XHTML', 'xhtml', lexXml],
  ['SVG', 'svg', lexXml],
  ['Vue', 'vue', lexXml],
  ['CSS', 'css', lexCss],
  ['SCSS', 'scss', lexCss],
  ['Sass', 'sass', lexCss],
  ['Less', 'less', lexCss],
  ['Markdown', 'markdown md', lexMarkdown],
  ['Diff', 'diff', lexDiff],
  ['Patch', 'patch', lexDiff],
  ['Dockerfile', 'dockerfile docker', shellLexer(true)],
  ['Makefile', 'makefile make mk', lexMakefile],
  ['CMake', 'cmake', lexCmake],
  ['LaTeX', 'latex', lexLatex],
  ['TeX', 'tex', lexLatex],
  ['Plain text', 'text txt plain', lexPlain],
];

const LANGUAGE_BY_TAG: ReadonlyMap<string, Language> = new Map(
  LANGUAGES.flatMap((language) => language[1].split(' ').map((tag) => [tag, language] as const)),
);

/**
 * The language that `lang` asks for, or undefined if it is none that is
 * known. Case does not matter, nor does a leading dot (`.ts`), nor what
 * follows the tag in the info string of a fenced block (`ts {1,3}`).
 */
function findLanguage(lang: string): Language | undefined {
  if (typeof lang !== 'string') return undefined;
  const tag = lang.trim().toLowerCase().replace(/^\.+/, '');
  let end = 0;
  while (end < tag.length && !isBlank(tag[end]) && !among(tag[end], '{,:')) end++;
  return LANGUAGE_BY_TAG.get(tag.slice(0, end));
}

// ------------------------------------------------------------------ the result

interface Span {
  kind: TokenKind;
  end: number;
}

/** Cuts `code` into lines of tokens along `spans`, which follow each other from its start. The rest is plain. */
function linesOfTokens(code: string, spans: readonly Span[]): CodeToken[][] {
  const lines: CodeToken[][] = [];
  let line: CodeToken[] = [];
  let kind: TokenKind = 'plain';
  /** Where the text of `kind` starts that is not in `line` yet, and how far the spans have come. */
  let from = 0;
  let at = 0;
  let newline = code.indexOf('\n');

  const flush = (to: number): void => {
    if (to > from) line.push({ kind, text: code.slice(from, to) });
    from = to;
  };
  const cover = (spanKind: TokenKind, end: number): void => {
    if (!(end > at)) return;
    if (spanKind !== kind) {
      flush(at);
      kind = spanKind;
    }
    while (newline !== -1 && newline < end) {
      flush(newline);
      lines.push(line);
      line = [];
      from = newline + 1;
      newline = code.indexOf('\n', from);
    }
    at = end;
  };

  for (const span of spans) cover(span.kind, Math.min(span.end, code.length));
  cover('plain', code.length);
  flush(code.length);
  lines.push(line);
  return lines;
}

/**
 * One array of tokens per line of `code`, which is split at every `\n`.
 * Joining the texts of a line's tokens gives back that line exactly. A line
 * without text has no tokens, neighbours of the same kind are one token, and
 * code in a language that is not known is plain.
 */
export function highlightCode(code: string, lang: string): CodeToken[][] {
  const source = typeof code === 'string' ? code : '';
  const language = findLanguage(lang);
  const spans: Span[] = [];
  try {
    language?.[2](source, (kind, end) => spans.push({ kind, end }));
  } catch {
    // A lexer that gives up leaves the code plain rather than half coloured.
    spans.length = 0;
  }
  return linesOfTokens(source, spans);
}

/** The display name of a language tag (`ts` gives `TypeScript`), or null if the tag is empty or not known. */
export function languageLabel(lang: string): string | null {
  return findLanguage(lang)?.[0] ?? null;
}
