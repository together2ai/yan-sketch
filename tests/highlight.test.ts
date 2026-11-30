/**
 * Syntax highlighting of code blocks: the kind every token of a language
 * gets, and what holds for every language whatever the code.
 */

import { describe, expect, test } from 'vitest';
import { highlightCode, languageLabel, type CodeToken, type TokenKind } from '../src/highlight';

const R = String.raw;
const TICK = '`';

type Pair = [TokenKind, string];

/**
 * The tokens of `code` in reading order as [kind, text] pairs. Plain tokens
 * come without the blanks around them, and not at all if they hold nothing
 * else.
 */
function tokens(code: string, lang: string): Pair[] {
  return highlightCode(code, lang)
    .flat()
    .map(({ kind, text }): Pair => [kind, kind === 'plain' ? text.trim() : text])
    .filter(([, text]) => text !== '');
}

/** Expects every one of `expected` among the tokens of `code`. */
function expectTokens(code: string, lang: string, expected: Pair[]): void {
  const found = tokens(code, lang);
  for (const pair of expected) expect(found).toContainEqual(pair);
}

/** The kinds of the tokens of every line of `code`. */
function kindsByLine(code: string, lang: string): TokenKind[][] {
  return highlightCode(code, lang).map((line) => line.map((token) => token.kind));
}

function textOf(line: CodeToken[]): string {
  return line.map((token) => token.text).join('');
}

/** Every language with the other tags it goes by. */
const TAGS: Record<string, string[]> = {
  c: ['h'],
  cpp: ['c++', 'cc', 'cxx', 'hpp', 'hxx', 'cuda', 'cu'],
  csharp: ['cs', 'c#'],
  java: [],
  kotlin: ['kt', 'kts'],
  swift: [],
  go: ['golang'],
  rust: ['rs'],
  javascript: ['js', 'jsx', 'mjs', 'cjs', 'node'],
  typescript: ['ts', 'tsx'],
  php: [],
  scala: [],
  dart: [],
  zig: [],
  glsl: ['hlsl', 'wgsl', 'shader'],
  'objective-c': ['objc', 'm'],
  python: ['py', 'python3'],
  ruby: ['rb'],
  lua: [],
  r: [],
  perl: ['pl'],
  shell: ['sh', 'bash', 'zsh'],
  console: ['shell-session'],
  powershell: ['ps1', 'pwsh'],
  sql: ['mysql', 'postgres', 'postgresql', 'sqlite', 'plsql'],
  matlab: ['octave'],
  julia: ['jl'],
  json: ['jsonc', 'json5'],
  yaml: ['yml'],
  toml: [],
  ini: ['conf', 'cfg', 'properties', 'env', 'dotenv'],
  xml: ['html', 'htm', 'svg', 'xhtml', 'vue'],
  css: ['scss', 'sass', 'less'],
  markdown: ['md'],
  diff: ['patch'],
  dockerfile: ['docker'],
  makefile: ['make', 'mk'],
  cmake: [],
  latex: ['tex'],
  protobuf: ['proto'],
  graphql: ['gql'],
  text: ['txt', 'plain'],
};
const CANONICAL = Object.keys(TAGS);
const ALL_TAGS = CANONICAL.flatMap((tag) => [tag, ...TAGS[tag]]);
/** The tags of a language that differ from it in how they write a string or a comment. */
const DIALECTS = ['mysql'];

/** A bit of everything that means something in some language, closed and left open. */
const NASTY = [
  '#!/usr/bin/env x',
  '',
  '  \t ',
  '// c /* d */ # e -- f % g ; h',
  "it's \"quoted\" `tick` ${hole} $VAR $(cmd) $<gen> %in%",
  `'''triple''' """triple""" r#"raw"# R"x(raw)x" @"verbatim" b'bytes' L"wide"`,
  `<tag attr="v" other='w' bare>&amp; text</tag> <!-- c --> <![CDATA[x]]> <?pi?> <br/>`,
  'key: value # c',
  '- item: [a, {b: c}]',
  '[section]',
  "a = 1.5e-3 + 0xFF - 1_000 * .5 / 1'000 % 12px",
  '+ added',
  '- removed',
  '@@ -1 +1 @@',
  '# Heading',
  '```js',
  'const x = `a${b + `c${d}`}e` / 2 /re[/]x/g;',
  '```',
  '\tTAB := $(make) ${VAR} $@ $$x',
  '\\begin{x} $math$ \\end{x} 100% \\\\',
  'FROM a AS b',
  '$ prompt "x" \\',
  '  joined',
  "α = \"ünïcödé\" + '😀' // 中文，全角",
  'weird \u0000     end\r',
  'crlf line\r',
  '#[attr(x)] [[nodiscard]] @decorator(1) #define X',
  "fn f<'a>(x: &'a str) -> 'b' { x!(1) }",
  'cat <<EOF',
  'heredoc $body',
  'EOF',
  '=begin',
  '=end',
  '%{',
  '%}',
  'text: |',
  '  block',
  'unterminated "string',
  "unterminated 'x",
  '*/ }} ]] )) >> ]]> --> =# #> "@',
  '/* open comment',
  '',
  'last line, no newline',
].join('\n');

// ----------------------------------------------------------------- invariants

describe('whatever the language and the code', () => {
  test.each([...ALL_TAGS, 'no-such-language', ''])('the tokens of %s give back the code, line by line', (tag) => {
    const lines = highlightCode(NASTY, tag);
    expect(lines.map(textOf)).toEqual(NASTY.split('\n'));
    for (const line of lines) {
      for (const [index, token] of line.entries()) {
        expect(token.text).not.toBe('');
        expect(token.text).not.toContain('\n');
        // Neighbours of the same kind are one token.
        if (index > 0) expect(token.kind).not.toBe(line[index - 1].kind);
      }
    }
  });

  test('a line without text has no tokens', () => {
    expect(highlightCode('', 'ts')).toEqual([[]]);
    expect(highlightCode('\n\n', 'ts')).toEqual([[], [], []]);
    expect(highlightCode('a\n\nb\n', 'python').map((line) => line.length)).toEqual([1, 0, 1, 0]);
  });

  test('code in a language that is not known is plain, one token a line', () => {
    const code = 'const a = "x"; // c\n\n  if (a) return 1;';
    for (const tag of ['', '   ', 'klingon', 'type script']) {
      expect(highlightCode(code, tag)).toEqual([
        [{ kind: 'plain', text: 'const a = "x"; // c' }],
        [],
        [{ kind: 'plain', text: '  if (a) return 1;' }],
      ]);
    }
  });

  test('plain text is a language of its own, and stays plain', () => {
    for (const tag of ['text', 'txt', 'plain']) {
      expect(highlightCode('if (x) "y" # z', tag)).toEqual([[{ kind: 'plain', text: 'if (x) "y" # z' }]]);
    }
  });

  test('a carriage return stays in its line', () => {
    const lines = highlightCode('let a = 1; // one\r\nlet b = "two";\r\n', 'js');
    expect(lines.map(textOf)).toEqual(['let a = 1; // one\r', 'let b = "two";\r', '']);
    expect(lines[0][lines[0].length - 1]).toEqual({ kind: 'comment', text: '// one\r' });
    expect(lines[1][0]).toEqual({ kind: 'keyword', text: 'let' });
  });

  test('nothing throws on what is no code at all', () => {
    for (const tag of CANONICAL) {
      expect(() => highlightCode(undefined as never, tag)).not.toThrow();
      expect(() => highlightCode('\\', tag)).not.toThrow();
      expect(() => highlightCode('\ud83d', tag)).not.toThrow();
    }
    expect(highlightCode(undefined as never, 'ts')).toEqual([[]]);
    expect(highlightCode('x', undefined as never)).toEqual([[{ kind: 'plain', text: 'x' }]]);
    expect(languageLabel(undefined as never)).toBeNull();
  });

  test('the same code gives the same tokens every time', () => {
    for (const tag of ['ts', 'python', 'html', 'yaml']) {
      expect(highlightCode(NASTY, tag)).toEqual(highlightCode(NASTY, tag));
    }
  });
});

describe('comments and strings that run over lines', () => {
  test('a block comment is one token on each of its lines', () => {
    expect(highlightCode('a /* one\n  two\n\nthree */ b', 'c')).toEqual([
      [
        { kind: 'plain', text: 'a ' },
        { kind: 'comment', text: '/* one' },
      ],
      [{ kind: 'comment', text: '  two' }],
      [],
      [
        { kind: 'comment', text: 'three */' },
        { kind: 'plain', text: ' b' },
      ],
    ]);
  });

  test('so is a string', () => {
    expect(kindsByLine('x = """a\nb\n"""\ny = 1', 'python')).toEqual([
      ['plain', 'operator', 'plain', 'string'],
      ['string'],
      ['string'],
      ['plain', 'operator', 'plain', 'number'],
    ]);
    const second = kindsByLine(`s := ${TICK}a\nb${TICK} + "c"`, 'go')[1];
    expect(second).toEqual(['string', 'plain', 'operator', 'plain', 'string']);
  });

  test('a string that may not run over lines ends with its line', () => {
    expect(tokens('a = "open\nb = 2', 'js')).toEqual([
      ['plain', 'a'],
      ['operator', '='],
      ['string', '"open'],
      ['plain', 'b'],
      ['operator', '='],
      ['number', '2'],
    ]);
    // A backslash joins the next line to it.
    expect(kindsByLine('a = "one \\\ntwo";', 'c')[1]).toEqual(['string', 'punctuation']);
    expect(kindsByLine('s = "open\nlocal x = 1', 'lua')[1][0]).toBe('keyword');
  });

  test('an ordinary string runs over lines in the languages that let it', () => {
    const rust = `fn main() {
    let q = "SELECT name
             FROM users WHERE type = 1 for update";
    run(q);
}`;
    expect(kindsByLine(rust, 'rust').slice(1, 4)).toEqual([
      ['plain', 'keyword', 'plain', 'operator', 'plain', 'string'],
      ['string', 'punctuation'],
      ['plain', 'function', 'punctuation', 'plain', 'punctuation'],
    ]);
    expect(kindsByLine('let b = b"one\ntwo";', 'rs')[1]).toEqual(['string', 'punctuation']);
    const cases: [string, string, TokenKind[]][] = [
      ['ruby', 's = "first\nsecond if true"', ['string']],
      ['ruby', "s = 'first\nsecond if true'", ['string']],
      ['perl', 'my $s = "first\nsecond if 1";', ['string', 'punctuation']],
      ['perl', "my $s = 'first\nsecond if 1';", ['string', 'punctuation']],
      ['julia', 's = "first\nsecond for x in y"', ['string']],
      ['julia', 's = raw"first\nsecond for x in y"', ['string']],
      ['r', 's <- "first\nsecond if (TRUE)"', ['string']],
      ['r', "s <- 'first\nsecond if (TRUE)'", ['string']],
      ['powershell', '$s = "first\nsecond if ($true)"', ['string']],
      ['powershell', "$s = 'first\nsecond if ($true)'", ['string']],
    ];
    for (const [tag, code, second] of cases) expect(kindsByLine(code, tag)[1], `${tag}: ${code}`).toEqual(second);
  });

  test('a quote that is escaped in the way of its language does not end the string', () => {
    // PowerShell escapes with a backtick, and a backslash is a character like any other.
    expect(tokens(`Write-Host "say ${TICK}"hi${TICK}" C:\\" -NoNewline`, 'powershell')).toEqual([
      ['function', 'Write-Host'],
      ['string', `"say ${TICK}"hi${TICK}" C:\\"`],
      ['attribute', '-NoNewline'],
    ]);
  });

  test('a comment that is never closed takes the rest', () => {
    expect(kindsByLine('a /* b\nc\nd', 'java').slice(1)).toEqual([['comment'], ['comment']]);
    expect(kindsByLine('<p><!-- b\nc', 'html')[1]).toEqual(['comment']);
  });

  test('comments nest where the language lets them', () => {
    const code = '/* a /* b */ c */ d';
    for (const tag of ['rust', 'swift', 'kotlin', 'scala', 'dart', 'zig']) {
      expect(tokens(code, tag)[0]).toEqual(['comment', '/* a /* b */ c */']);
    }
    expect(tokens(code, 'c')[0]).toEqual(['comment', '/* a /* b */']);
    expect(tokens('#= a #= b =# c =# d', 'julia')[0]).toEqual(['comment', '#= a #= b =# c =#']);
  });
});

// --------------------------------------------------------------- the C family

describe('the C family', () => {
  test('C: directives, comments, types, calls and literals', () => {
    const code = R`#include <stdio.h>
#define MAX(a, b) ((a) > (b) ? (a) : (b)) // larger
static const char *name = "hi\n";
int main(int argc, char **argv) {
  unsigned long n = 0xFFul + 1.5e-3f;
  char c = 'x'; wchar_t w = L'y';
  struct point p = { .x = 1 };
  if (n > MAX_SIZE) return NULL;
  printf("%d\n", n);
}`;
    expectTokens(code, 'c', [
      ['meta', '#include <stdio.h>'],
      ['meta', '#define MAX(a, b) ((a) > (b) ? (a) : (b)) '],
      ['comment', '// larger'],
      ['keyword', 'static'],
      ['keyword', 'const'],
      ['type', 'char'],
      ['string', R`"hi\n"`],
      ['type', 'int'],
      ['function', 'main'],
      ['type', 'unsigned'],
      ['number', '0xFFul'],
      ['number', '1.5e-3f'],
      ['string', "'x'"],
      ['type', 'wchar_t'],
      ['string', "L'y'"],
      ['keyword', 'struct'],
      ['type', 'point'],
      ['keyword', 'if'],
      ['constant', 'MAX_SIZE'],
      ['keyword', 'return'],
      ['constant', 'NULL'],
      ['function', 'printf'],
      ['operator', '**'],
      ['punctuation', ');'],
    ]);
  });

  test('C: a directive goes on over the lines a backslash joins', () => {
    expect(kindsByLine('#define F(x) \\\n  do_it(x)\nint y;', 'c')).toEqual([
      ['meta'],
      ['meta'],
      ['type', 'plain', 'punctuation'],
    ]);
    // Only at the start of a line.
    expect(tokens('a # b', 'c')).toEqual([
      ['plain', 'a'],
      ['operator', '#'],
      ['plain', 'b'],
    ]);
  });

  test('C++: raw strings, attributes, digit separators and its own keywords', () => {
    const code = R`template <typename T>
class Stack : public Base {
  [[nodiscard]] auto top() const -> T& { return items_.back(); }
  std::vector<T> items_;
};
auto s = R"sql(SELECT "x" \ )" still)sql" + u8"text";
constexpr int big = 1'000'000; auto p = nullptr; char q = '\'';`;
    expectTokens(code, 'cpp', [
      ['keyword', 'template'],
      ['keyword', 'typename'],
      ['type', 'T'],
      ['keyword', 'class'],
      ['type', 'Stack'],
      ['keyword', 'public'],
      ['type', 'Base'],
      ['meta', '[[nodiscard]]'],
      ['function', 'top'],
      ['function', 'back'],
      ['type', 'vector'],
      ['string', R`R"sql(SELECT "x" \ )" still)sql"`],
      ['string', 'u8"text"'],
      ['keyword', 'constexpr'],
      ['number', "1'000'000"],
      ['constant', 'nullptr'],
      ['string', R`'\''`],
    ]);
  });

  test('C++: a raw string runs over lines to its own closing mark', () => {
    expect(kindsByLine('auto s = R"(one\n"two"\n)";', 'c++').slice(1)).toEqual([['string'], ['string', 'punctuation']]);
    // In C the same text is a name and an ordinary string.
    expect(tokens('x = R"(a)" + 1', 'c')).toEqual([
      ['plain', 'x'],
      ['operator', '='],
      ['type', 'R'],
      ['string', '"(a)"'],
      ['operator', '+'],
      ['number', '1'],
    ]);
  });

  test('C#: verbatim and interpolated strings', () => {
    const code = R`#region Types
[Serializable]
public record Person(string Name) {
  private readonly string path = @"C:\dir\" + $"{Name}" + "\"";
  public async Task<int> RunAsync() => await Task.FromResult(list.Count);
}`;
    expectTokens(code, 'cs', [
      ['meta', '#region Types'],
      ['keyword', 'public'],
      ['keyword', 'record'],
      ['type', 'Person'],
      ['type', 'string'],
      ['string', R`@"C:\dir\"`],
      ['string', '$"{Name}"'],
      ['string', R`"\""`],
      ['keyword', 'async'],
      ['type', 'Task'],
      ['function', 'RunAsync'],
      ['function', 'FromResult'],
      ['keyword', 'await'],
    ]);
    // A member after a dot is no type, capital or not.
    expect(tokens('list.Count', 'csharp')).toEqual([
      ['plain', 'list'],
      ['punctuation', '.'],
      ['plain', 'Count'],
    ]);
    expect(kindsByLine('var s = @"a\n""b"" c";', 'c#')[1]).toEqual(['string', 'punctuation']);
  });

  test('Java: annotations, text blocks and generics', () => {
    const code = `@Override
public final class Main<T extends Comparable<T>> implements Runnable {
  private static final int MAX_COUNT = 10_000;
  String text = """
      it's "text" \\
      """;
  void run() throws IOException { List<String> xs = new ArrayList<>(); char c = 'a'; long n = 10L; }
}`;
    expectTokens(code, 'java', [
      ['meta', '@Override'],
      ['keyword', 'final'],
      ['keyword', 'class'],
      ['type', 'Main'],
      ['keyword', 'extends'],
      ['type', 'Comparable'],
      ['keyword', 'implements'],
      ['type', 'Runnable'],
      ['type', 'int'],
      ['constant', 'MAX_COUNT'],
      ['number', '10_000'],
      ['string', '"""'],
      ['string', '      it\'s "text" \\'],
      ['type', 'void'],
      ['function', 'run'],
      ['keyword', 'throws'],
      ['type', 'IOException'],
      ['keyword', 'new'],
      ['type', 'ArrayList'],
      ['string', "'a'"],
      ['number', '10L'],
    ]);
  });

  test('Kotlin: functions, string templates and nullable types', () => {
    const code = `data class User(val name: String, val age: Int = 0)
fun String.shout(): String = "$this!".uppercase()
suspend fun <T> load(id: Long?): T? = when (id) { null -> null; else -> TODO("later") }
val raw = """a "quoted" \\d"""`;
    expectTokens(code, 'kotlin', [
      ['keyword', 'data'],
      ['keyword', 'class'],
      ['type', 'User'],
      ['keyword', 'val'],
      ['type', 'String'],
      ['type', 'Int'],
      ['keyword', 'fun'],
      ['function', 'shout'],
      ['string', '"$this!"'],
      ['function', 'uppercase'],
      ['keyword', 'suspend'],
      ['function', 'load'],
      ['keyword', 'when'],
      ['constant', 'null'],
      ['function', 'TODO'],
      ['string', '"""a "quoted" \\d"""'],
    ]);
    // The type an extension function is added to is not its name.
    expect(tokens('fun String.shout()', 'kt').slice(0, 2)).toEqual([
      ['keyword', 'fun'],
      ['type', 'String'],
    ]);
  });

  test('Swift: attributes, raw strings and optional chaining', () => {
    const code = `@MainActor
final class Model: ObservableObject {
  @Published var items: [String] = []
  func load(_ id: Int) async throws -> String? {
    guard let url = URL(string: #"C:\\path"#) else { return nil }
    #if DEBUG
    print("loaded \\(id)")
    #endif
    return items.first?.uppercased()
  }
}`;
    expectTokens(code, 'swift', [
      ['meta', '@MainActor'],
      ['keyword', 'final'],
      ['type', 'Model'],
      ['type', 'ObservableObject'],
      ['meta', '@Published'],
      ['keyword', 'func'],
      ['function', 'load'],
      ['keyword', 'async'],
      ['keyword', 'throws'],
      ['keyword', 'guard'],
      ['keyword', 'let'],
      ['function', 'URL'],
      ['string', '#"C:\\path"#'],
      ['constant', 'nil'],
      ['meta', '#if'],
      ['constant', 'DEBUG'],
      ['string', '"loaded \\(id)"'],
      ['meta', '#endif'],
      ['function', 'uppercased'],
    ]);
  });

  test('Go: raw strings, runes and built-in types', () => {
    const code = `package main
import "fmt"
type Point struct { X, Y float64 }
func (p *Point) Len() float64 { return math.Sqrt(p.X * p.X) }
func main() {
	s := ${TICK}raw \\n "x"${TICK}
	r := 'a'
	var m map[string]int = nil
	fmt.Println(s, r, m, 0x1F, 1e9, iota)
}`;
    expectTokens(code, 'go', [
      ['keyword', 'package'],
      ['keyword', 'import'],
      ['string', '"fmt"'],
      ['keyword', 'type'],
      ['type', 'Point'],
      ['keyword', 'struct'],
      ['type', 'float64'],
      ['keyword', 'func'],
      ['function', 'Len'],
      ['function', 'Sqrt'],
      ['function', 'main'],
      ['operator', ':='],
      ['string', `${TICK}raw \\n "x"${TICK}`],
      ['string', "'a'"],
      ['keyword', 'map'],
      ['type', 'string'],
      ['type', 'int'],
      ['constant', 'nil'],
      ['function', 'Println'],
      ['number', '0x1F'],
      ['number', '1e9'],
      ['constant', 'iota'],
    ]);
    // A capital exports a name in Go; it does not make it a type.
    expect(tokens('X, Y float64', 'golang')[0]).toEqual(['plain', 'X']);
  });

  test('Rust: lifetimes are not characters', () => {
    const code = `pub struct Point<'a> { name: &'a str }
impl<'a> Point<'a> { fn new(name: &'a str) -> Self { Self { name } } }
let c = 'x'; let nl = '\\n'; let q = '\\''; let u = '\\u{1F600}'; let e = '😀'; let b = b'a';
'outer: loop { break 'outer; }
let s: &'static str = "it's";`;
    const found = tokens(code, 'rust');
    for (const text of ["'a", "'outer", "'static"]) {
      expect(found).toContainEqual(['variable', text]);
      expect(found).not.toContainEqual(['string', text]);
    }
    for (const text of ["'x'", "'\\n'", "'\\''", "'\\u{1F600}'", "'😀'", "b'a'", '"it\'s"']) {
      expect(found).toContainEqual(['string', text]);
    }
    // Nothing after a lifetime is swallowed by a string.
    expect(tokens("fn f<'a>(x: &'a str) {}", 'rs')).toEqual([
      ['keyword', 'fn'],
      ['function', 'f'],
      ['operator', '<'],
      ['variable', "'a"],
      ['operator', '>'],
      ['punctuation', '('],
      ['plain', 'x'],
      ['punctuation', ':'],
      ['operator', '&'],
      ['variable', "'a"],
      ['type', 'str'],
      ['punctuation', ')'],
      ['punctuation', '{}'],
    ]);
  });

  test('Rust: attributes, raw strings, macros and suffixed numbers', () => {
    const code = `#![allow(dead_code)]
#[derive(Debug, Clone)]
enum Shape { Circle(f64), Square }
fn main() {
    let s = r#"raw "quoted" \\ text"# ; let t = br##"a "# b"##; let bytes = b"\\x00";
    let v: Vec<u32> = vec![1u32, 0xff_u8, 0b1010, 1_000.5e3];
    println!("{:?} {}", v, MAX_LEN);
    let t = Some(None).unwrap_or(true);
    match x { Shape::Circle(r) => r as usize, _ => 0 }
}`;
    expectTokens(code, 'rust', [
      ['meta', '#![allow(dead_code)]'],
      ['meta', '#[derive(Debug, Clone)]'],
      ['keyword', 'enum'],
      ['type', 'Shape'],
      ['function', 'Circle'],
      ['type', 'f64'],
      ['type', 'Square'],
      ['string', 'r#"raw "quoted" \\ text"#'],
      ['string', 'br##"a "# b"##'],
      ['string', 'b"\\x00"'],
      ['type', 'Vec'],
      ['type', 'u32'],
      ['function', 'vec!'],
      ['number', '1u32'],
      ['number', '0xff_u8'],
      ['number', '0b1010'],
      ['number', '1_000.5e3'],
      ['function', 'println!'],
      ['constant', 'MAX_LEN'],
      ['function', 'Some'],
      ['constant', 'None'],
      ['constant', 'true'],
      ['keyword', 'match'],
      ['keyword', 'as'],
      ['type', 'usize'],
    ]);
    // `!=` is no macro call.
    expect(tokens('a != b', 'rust')).toEqual([
      ['plain', 'a'],
      ['operator', '!='],
      ['plain', 'b'],
    ]);
  });

  test('JavaScript: template literals keep their holes as code', () => {
    const code = `const s = ${TICK}a \${user.name + ${TICK}<\${1 + 2}>${TICK}} b \\${TICK} \\\${x}${TICK};`;
    expect(tokens(code, 'js')).toEqual([
      ['keyword', 'const'],
      ['plain', 's'],
      ['operator', '='],
      ['string', `${TICK}a `],
      ['punctuation', '${'],
      ['plain', 'user'],
      ['punctuation', '.'],
      ['plain', 'name'],
      ['operator', '+'],
      ['string', `${TICK}<`],
      ['punctuation', '${'],
      ['number', '1'],
      ['operator', '+'],
      ['number', '2'],
      ['punctuation', '}'],
      ['string', `>${TICK}`],
      ['punctuation', '}'],
      ['string', ` b \\${TICK} \\\${x}${TICK}`],
      ['punctuation', ';'],
    ]);
  });

  test('JavaScript: a template literal runs over lines, and braces in a hole do not close it', () => {
    const code = `x = ${TICK}one\n\${ { a: {} }.a }\nthree${TICK}; y = 1`;
    expect(tokens(code, 'javascript')).toEqual([
      ['plain', 'x'],
      ['operator', '='],
      ['string', `${TICK}one`],
      ['punctuation', '${'],
      ['punctuation', '{'],
      ['plain', 'a'],
      ['punctuation', ':'],
      ['punctuation', '{}'],
      ['punctuation', '}.'],
      ['plain', 'a'],
      ['punctuation', '}'],
      ['string', `three${TICK}`],
      ['punctuation', ';'],
      ['plain', 'y'],
      ['operator', '='],
      ['number', '1'],
    ]);
  });

  test('JavaScript: regular expressions, and the divisions that are none', () => {
    const code = R`const re = /[a-z"'/]+\/x/gi.test(s) ? a / 2 / b : (x) / y;`;
    expectTokens(code, 'js', [
      ['string', R`/[a-z"'/]+\/x/gi`],
      ['function', 'test'],
      ['operator', '/'],
      ['number', '2'],
    ]);
    expect(tokens(code, 'js').filter(([kind]) => kind === 'string')).toHaveLength(1);
    expectTokens(`return /'/.test(s) || s.split(/"/);`, 'js', [
      ['string', "/'/"],
      ['string', '/"/'],
    ]);
    // A slash that nothing closes on its line divides.
    expect(tokens('a = / 2\nb = "x"', 'js')).toContainEqual(['string', '"x"']);
  });

  test('JavaScript: keywords, constants, classes and calls', () => {
    const code = `import { readFile } from 'node:fs';
export default class Foo extends Bar {
  static #count = 0;
  async *items() { yield await this.load(null ?? undefined, NaN, 0x1Fn, 1_000n, .5e3); }
}
const fn = (a, b = "it's") => new Map([[a, typeof b]]);
obj.default.class = Math.max(MAX_VALUE, -Infinity);`;
    expectTokens(code, 'node', [
      ['keyword', 'import'],
      ['keyword', 'from'],
      ['string', "'node:fs'"],
      ['keyword', 'export'],
      ['keyword', 'default'],
      ['keyword', 'class'],
      ['type', 'Foo'],
      ['keyword', 'extends'],
      ['type', 'Bar'],
      ['keyword', 'static'],
      ['keyword', 'async'],
      ['function', 'items'],
      ['keyword', 'yield'],
      ['keyword', 'await'],
      ['keyword', 'this'],
      ['function', 'load'],
      ['constant', 'null'],
      ['constant', 'undefined'],
      ['constant', 'NaN'],
      ['number', '0x1Fn'],
      ['number', '1_000n'],
      ['number', '.5e3'],
      ['string', '"it\'s"'],
      ['operator', '=>'],
      ['keyword', 'new'],
      ['type', 'Map'],
      ['keyword', 'typeof'],
      ['type', 'Math'],
      ['function', 'max'],
      ['constant', 'MAX_VALUE'],
      ['constant', 'Infinity'],
    ]);
    // After a dot a keyword is only the name of a member; after the dots of a spread it is itself.
    expect(tokens('obj.default.class = 1', 'js').filter(([kind]) => kind === 'keyword')).toEqual([]);
    expect(tokens('f(...this.items)', 'js')).toContainEqual(['keyword', 'this']);
  });

  test('TypeScript: types, decorators and its own keywords', () => {
    const code = `@Component({ selector: 'app' })
export abstract class Store<T extends object> implements Readable {
  private readonly items: Map<string, number> = new Map();
  async load(path: string): Promise<void> {}
}
type Id = string | null;
interface Shape { kind: 'circle'; r: number }
declare enum Color { Red, Green }
const x = y as unknown satisfies never;`;
    expectTokens(code, 'tsx', [
      ['meta', '@Component'],
      ['keyword', 'abstract'],
      ['type', 'Store'],
      ['type', 'T'],
      ['type', 'object'],
      ['keyword', 'implements'],
      ['type', 'Readable'],
      ['keyword', 'private'],
      ['keyword', 'readonly'],
      ['type', 'Map'],
      ['type', 'string'],
      ['type', 'number'],
      ['function', 'load'],
      ['type', 'Promise'],
      ['type', 'void'],
      ['keyword', 'type'],
      ['type', 'Id'],
      ['constant', 'null'],
      ['keyword', 'interface'],
      ['type', 'Shape'],
      ['string', "'circle'"],
      ['keyword', 'declare'],
      ['keyword', 'enum'],
      ['type', 'Color'],
      ['keyword', 'as'],
      ['type', 'unknown'],
      ['keyword', 'satisfies'],
      ['type', 'never'],
    ]);
    // In JavaScript these are names like any other.
    expect(tokens('let number = string', 'js')).toEqual([
      ['keyword', 'let'],
      ['plain', 'number'],
      ['operator', '='],
      ['plain', 'string'],
    ]);
  });

  test('PHP: variables, both kinds of comment and strings over lines', () => {
    const code = `<?php
#[Route('/x')]
final class Repo extends Base {
  public function find(int $id): ?User { // one
    # two
    $sql = "SELECT *
      FROM users";
    return $this->db->query($sql, [$id]) ?? null;
  }
}
?>`;
    expectTokens(code, 'php', [
      ['meta', '<?php'],
      ['meta', "#[Route('/x')]"],
      ['keyword', 'final'],
      ['type', 'Repo'],
      ['keyword', 'function'],
      ['function', 'find'],
      ['type', 'int'],
      ['variable', '$id'],
      ['type', 'User'],
      ['comment', '// one'],
      ['comment', '# two'],
      ['variable', '$sql'],
      ['string', '"SELECT *'],
      ['string', '      FROM users"'],
      ['variable', '$this'],
      ['function', 'query'],
      ['constant', 'null'],
      ['meta', '?>'],
    ]);
    // Code needs no opening mark to be read as code.
    expect(tokens('$a = strlen("x");', 'php').slice(0, 3)).toEqual([
      ['variable', '$a'],
      ['operator', '='],
      ['function', 'strlen'],
    ]);
  });

  test('PHP: what lies outside the code is markup, and stays plain', () => {
    const code = `<?php if ($x): ?>
  <p>Don't do this</p>
<?php endif; // done ?>
<p>More</p>
<?= $title ?> it's <?php echo "x"; ?>`;
    expect(tokens(code, 'php')).toEqual([
      ['meta', '<?php'],
      ['keyword', 'if'],
      ['punctuation', '('],
      ['variable', '$x'],
      ['punctuation', '):'],
      ['meta', '?>'],
      ['plain', "<p>Don't do this</p>"],
      ['meta', '<?php'],
      ['keyword', 'endif'],
      ['punctuation', ';'],
      ['comment', '// done '],
      ['meta', '?>'],
      ['plain', '<p>More</p>'],
      ['meta', '<?='],
      ['variable', '$title'],
      ['meta', '?>'],
      ['plain', "it's"],
      ['meta', '<?php'],
      ['keyword', 'echo'],
      ['string', '"x"'],
      ['punctuation', ';'],
      ['meta', '?>'],
    ]);
    // A text that starts with a tag is markup up to the first mark that opens code.
    expect(tokens(`<p class="a">It's</p>\n<?php echo 1; # one ?>\n<b>it's</b>`, 'php')).toEqual([
      ['plain', `<p class="a">It's</p>`],
      ['meta', '<?php'],
      ['keyword', 'echo'],
      ['number', '1'],
      ['punctuation', ';'],
      ['comment', '# one '],
      ['meta', '?>'],
      ['plain', "<b>it's</b>"],
    ]);
  });

  test('PHP: a here-document is a string up to its closing mark', () => {
    const code = `<?php
$x = <<<EOT
It's heredoc $var
  EOT;
echo <<<'RAW'
it's raw, and no EOT
RAW . $x;`;
    expect(kindsByLine(code, 'php')).toEqual([
      ['meta'],
      ['variable', 'plain', 'operator', 'plain', 'string'],
      ['string'],
      ['string', 'punctuation'],
      ['keyword', 'plain', 'string'],
      ['string'],
      ['string', 'plain', 'punctuation', 'plain', 'variable', 'punctuation'],
    ]);
  });

  test('Scala: characters, symbols and interpolated strings', () => {
    const code = `case class User(name: String, age: Int)
object Main extends App {
  val c = 'a'; val sym = 'tag
  def greet[T](u: User): String = s"Hi \${u.name}" + raw"\\d" + """multi "line" """
  @tailrec def loop(n: Int): Int = if (n == 0) 0 else loop(n - 1)
}`;
    expectTokens(code, 'scala', [
      ['keyword', 'case'],
      ['keyword', 'class'],
      ['type', 'User'],
      ['keyword', 'object'],
      ['type', 'Main'],
      ['keyword', 'extends'],
      ['keyword', 'val'],
      ['string', "'a'"],
      ['variable', "'tag"],
      ['keyword', 'def'],
      ['function', 'greet'],
      ['string', 's"Hi ${u.name}"'],
      ['string', 'raw"\\d"'],
      ['string', '"""multi "line" """'],
      ['meta', '@tailrec'],
      ['function', 'loop'],
    ]);
  });

  test('Dart: raw and triple-quoted strings', () => {
    const code = `import 'dart:async';
class Counter extends StatelessWidget {
  final int count; static const maxCount = 10;
  @override
  Widget build(BuildContext context) => Text(r'raw \\n $x' + '''it's
two''' + "$count");
  Future<void> run() async { await Future.delayed(Duration(seconds: 1)); }
}`;
    expectTokens(code, 'dart', [
      ['keyword', 'import'],
      ['string', "'dart:async'"],
      ['type', 'Counter'],
      ['keyword', 'final'],
      ['type', 'int'],
      ['meta', '@override'],
      ['type', 'Widget'],
      ['function', 'build'],
      ['function', 'Text'],
      ['string', "r'raw \\n $x'"],
      ['string', "'''it's"],
      ['string', "two'''"],
      ['string', '"$count"'],
      ['type', 'Future'],
      ['type', 'void'],
      ['keyword', 'async'],
      ['keyword', 'await'],
      ['function', 'delayed'],
    ]);
  });

  test('Zig: built-in functions and strings that are written line by line', () => {
    const code = `const std = @import("std");
pub fn main() !void {
    const text =
        \\\\line "one"
        \\\\line two
    ;
    var x: u8 = 'a'; const n: usize = 0x10; // note
    if (x == undefined) return error.Oops;
}`;
    expectTokens(code, 'zig', [
      ['keyword', 'const'],
      ['function', '@import'],
      ['string', '"std"'],
      ['keyword', 'pub'],
      ['keyword', 'fn'],
      ['function', 'main'],
      ['type', 'void'],
      ['string', '\\\\line "one"'],
      ['string', '\\\\line two'],
      ['type', 'u8'],
      ['string', "'a'"],
      ['type', 'usize'],
      ['number', '0x10'],
      ['comment', '// note'],
      ['constant', 'undefined'],
      ['keyword', 'error'],
    ]);
  });

  test('shaders: vector types, directives and attributes', () => {
    const glsl = `#version 330 core
uniform sampler2D tex; in vec2 uv; out vec4 color;
void main() { color = texture(tex, uv) * vec4(1.0, 0.5f, 0, 1); }`;
    expectTokens(glsl, 'glsl', [
      ['meta', '#version 330 core'],
      ['keyword', 'uniform'],
      ['type', 'sampler2D'],
      ['keyword', 'in'],
      ['type', 'vec2'],
      ['type', 'vec4'],
      ['type', 'void'],
      ['function', 'main'],
      ['function', 'texture'],
      ['number', '1.0'],
      ['number', '0.5f'],
    ]);
    const wgsl = '@vertex fn vs(@location(0) pos: vec3f) -> @builtin(position) vec4f { return vec4f(pos, 1.0); }';
    expectTokens(wgsl, 'wgsl', [
      ['meta', '@vertex'],
      ['keyword', 'fn'],
      ['function', 'vs'],
      ['meta', '@location'],
      ['type', 'vec3f'],
      ['keyword', 'return'],
    ]);
    expectTokens('cbuffer Scene : register(b0) { float4x4 view; }', 'hlsl', [
      ['keyword', 'cbuffer'],
      ['type', 'float4x4'],
    ]);
  });

  test('Objective-C: keywords and strings that start with @', () => {
    const code = `#import <Foundation/Foundation.h>
@interface Person : NSObject
@property (nonatomic, copy) NSString *name;
@end
@implementation Person
- (BOOL)isNamed:(NSString *)other { return [self.name isEqualToString:@"x"] ? YES : NO; }
@end`;
    expectTokens(code, 'objc', [
      ['meta', '#import <Foundation/Foundation.h>'],
      ['keyword', '@interface'],
      ['type', 'Person'],
      ['type', 'NSObject'],
      ['keyword', '@property'],
      ['keyword', 'nonatomic'],
      ['type', 'NSString'],
      ['keyword', '@end'],
      ['keyword', '@implementation'],
      ['type', 'BOOL'],
      ['keyword', 'self'],
      ['string', '@"x"'],
      ['constant', 'YES'],
      ['constant', 'NO'],
    ]);
  });

  test('Protobuf and GraphQL', () => {
    const proto = `syntax = "proto3";
message Person { repeated int32 ids = 2; } // c
service S { rpc Get(Req) returns (Res); }`;
    expectTokens(proto, 'proto', [
      ['keyword', 'syntax'],
      ['string', '"proto3"'],
      ['keyword', 'message'],
      ['type', 'Person'],
      ['keyword', 'repeated'],
      ['type', 'int32'],
      ['number', '2'],
      ['comment', '// c'],
      ['keyword', 'rpc'],
      ['function', 'Get'],
      ['keyword', 'returns'],
    ]);
    const graphql = `# c
query GetUser($id: ID!) { user(id: $id) @include(if: true) { name } }
"""doc"""
type User { id: ID! }`;
    expectTokens(graphql, 'gql', [
      ['comment', '# c'],
      ['keyword', 'query'],
      ['function', 'GetUser'],
      ['variable', '$id'],
      ['type', 'ID'],
      ['meta', '@include'],
      ['constant', 'true'],
      ['string', '"""doc"""'],
      ['keyword', 'type'],
      ['type', 'User'],
    ]);
  });

  test('a word that names a type does so on its own line, and not as the name of a member', () => {
    const typescript = 'const kind = action.type\nconsole.log(kind)\nconst k2 = other.type;\nconsole.log(k2)';
    const lines = kindsByLine(typescript, 'ts');
    expect(lines[1]).toEqual(['plain', 'punctuation', 'function', 'punctuation', 'plain', 'punctuation']);
    expect(lines[3]).toEqual(lines[1]);
    expect(tokens('klass = record.class\nputs klass', 'ruby')).not.toContainEqual(['type', 'puts']);
    expect(tokens('val k = String::class\nprintln(k)', 'kotlin')).toContainEqual(['function', 'println']);
    expect(kindsByLine('query {\n  node {\n    type\n    name\n  }\n}', 'graphql')[3]).toEqual(['plain']);
    // Nor does the name of a member on the same line, or the word that names a function.
    expect(tokens('a = b.class c', 'ruby')).toEqual([
      ['plain', 'a'],
      ['operator', '='],
      ['plain', 'b'],
      ['punctuation', '.'],
      ['plain', 'class c'],
    ]);
    expect(tokens('const f = spec.function\nrun', 'ts')).not.toContainEqual(['function', 'run']);
    expect(tokens('val m = mapOf(Foo::class to 1)', 'kt')).toContainEqual(['plain', 'to']);
    // On the line of the word, the name still is what the word makes it.
    expect(tokens('type alias = number\nclass lower {}\nfunction named() {}', 'ts')).toEqual(
      expect.arrayContaining([
        ['type', 'alias'],
        ['type', 'lower'],
        ['function', 'named'],
      ]),
    );
  });
});

// -------------------------------------------------------- scripting languages

describe('scripting languages', () => {
  test('Python: triple quotes and string prefixes', () => {
    const code = `x = """one "two"
it's three""" + '''a'''
r = r'raw\\d' + Rb"bytes\\x00" + f"{n!r} it's" + u'x' + bR'y' + F"""f
g"""
rest = 1`;
    expectTokens(code, 'python', [
      ['string', '"""one "two"'],
      ['string', 'it\'s three"""'],
      ['string', "'''a'''"],
      ['string', "r'raw\\d'"],
      ['string', 'Rb"bytes\\x00"'],
      ['string', 'f"{n!r} it\'s"'],
      ['string', "u'x'"],
      ['string', "bR'y'"],
      ['string', 'F"""f'],
      ['string', 'g"""'],
      ['number', '1'],
    ]);
    // A name that only starts like a prefix is a name.
    expect(tokens('bar = fr + rb', 'py')).toEqual([
      ['plain', 'bar'],
      ['operator', '='],
      ['plain', 'fr'],
      ['operator', '+'],
      ['plain', 'rb'],
    ]);
  });

  test('Python: decorators, definitions, constants and comments', () => {
    const code = `#!/usr/bin/env python3
import os
@app.route("/x")
class Foo(Base):
    def run(self, n: int = 0x1F) -> None:
        if n is None or not True: return 1_000 @ m
        print(MAX_N, 1e-3j, len(self.items))  # note`;
    expectTokens(code, 'python3', [
      ['meta', '#!/usr/bin/env python3'],
      ['keyword', 'import'],
      ['meta', '@app.route'],
      ['string', '"/x"'],
      ['keyword', 'class'],
      ['type', 'Foo'],
      ['type', 'Base'],
      ['keyword', 'def'],
      ['function', 'run'],
      ['type', 'int'],
      ['number', '0x1F'],
      ['operator', '->'],
      ['constant', 'None'],
      ['keyword', 'is'],
      ['keyword', 'not'],
      ['constant', 'True'],
      ['keyword', 'return'],
      ['number', '1_000'],
      ['operator', '@'],
      ['function', 'print'],
      ['constant', 'MAX_N'],
      ['number', '1e-3j'],
      ['function', 'len'],
      ['comment', '# note'],
    ]);
  });

  test('Ruby: symbols, instance variables and names that end in a mark', () => {
    const code = `=begin
doc "x"
=end
class Foo < Bar
  attr_reader :name
  def empty?(x) = @items.empty? && $stdout.puts("#{x}")
  h = { key: :value, "a" => 1 } if x =~ /a"b/ # note
  Foo::Bar.new.save!
end`;
    expectTokens(code, 'ruby', [
      ['comment', '=begin'],
      ['comment', 'doc "x"'],
      ['comment', '=end'],
      ['keyword', 'class'],
      ['type', 'Foo'],
      ['type', 'Bar'],
      ['keyword', 'attr_reader'],
      ['constant', ':name'],
      ['keyword', 'def'],
      ['function', 'empty?'],
      ['variable', '@items'],
      ['variable', '$stdout'],
      ['function', 'puts'],
      ['string', '"#{x}"'],
      ['constant', ':value'],
      ['string', '/a"b/'],
      ['comment', '# note'],
      ['function', 'save!'],
      ['keyword', 'end'],
    ]);
    // The colons of a scope are not the start of a symbol.
    expect(tokens('Foo::Bar', 'rb')).toEqual([
      ['type', 'Foo'],
      ['punctuation', '::'],
      ['type', 'Bar'],
    ]);
  });

  test('Ruby: here-documents, and text between delimiters of its own', () => {
    const code = `sql = <<~SQL.strip
  SELECT 'it''s' -- don't
SQL
puts <<-EOS, "x"
  it's
  EOS
list = %w[don't stop] + %i[a b]
re = %r{["']}i
out <<"abc" <<'x'
x = total % count
arr << item if 1<<BITS`;
    const found = tokens(code, 'ruby');
    expect(found.filter(([kind]) => kind === 'string').map(([, text]) => text)).toEqual([
      '<<~SQL',
      "  SELECT 'it''s' -- don't",
      'SQL',
      '<<-EOS',
      '"x"',
      "  it's",
      '  EOS',
      "%w[don't stop]",
      '%i[a b]',
      `%r{["']}i`,
      '"abc"',
      "'x'",
    ]);
    expect(found.slice(0, 5)).toEqual([
      ['plain', 'sql'],
      ['operator', '='],
      ['string', '<<~SQL'],
      ['punctuation', '.'],
      ['plain', 'strip'],
    ]);
    // After a value the same signs divide and shift.
    expect(found.slice(-9)).toEqual([
      ['operator', '%'],
      ['plain', 'count'],
      ['plain', 'arr'],
      ['operator', '<<'],
      ['plain', 'item'],
      ['keyword', 'if'],
      ['number', '1'],
      ['operator', '<<'],
      ['constant', 'BITS'],
    ]);
  });

  test('Ruby: a here-document that nothing closes takes the rest', () => {
    expect(kindsByLine("x = <<~EOS\n  it's\nputs 1", 'rb').slice(1)).toEqual([['string'], ['string']]);
  });

  test('Ruby: a slash after a name opens a regular expression if only a blank comes before it', () => {
    expect(tokens(`text = name.gsub /'/, '"'\nputs text`, 'ruby')).toEqual([
      ['plain', 'text'],
      ['operator', '='],
      ['plain', 'name'],
      ['punctuation', '.'],
      ['plain', 'gsub'],
      ['string', "/'/"],
      ['punctuation', ','],
      ['string', `'"'`],
      ['plain', 'puts text'],
    ]);
    const divisions = tokens('a = b / c + d/e + f /= 2 / g', 'ruby');
    expect(divisions.filter(([kind]) => kind === 'string')).toEqual([]);
  });

  test('Lua: long comments and long strings', () => {
    const code = `--[[ long
comment ]] local a = 1
local s = [==[long ]] string]==]
function M.add(a, b) return a + b end -- note
if x ~= nil then print(#t .. "x") end`;
    expectTokens(code, 'lua', [
      ['comment', '--[[ long'],
      ['comment', 'comment ]]'],
      ['keyword', 'local'],
      ['string', '[==[long ]] string]==]'],
      ['keyword', 'function'],
      ['function', 'add'],
      ['keyword', 'return'],
      ['keyword', 'end'],
      ['comment', '-- note'],
      ['operator', '~='],
      ['constant', 'nil'],
      ['keyword', 'then'],
      ['function', 'print'],
      ['string', '"x"'],
    ]);
  });

  test('R: names with dots, arrows and operators between percent signs', () => {
    const code = `library(dplyr)
df <- data.frame(x = 1:10, y = c(TRUE, NA))
res <- df %>% filter(x %in% c(1L, 2.5e3)) # comment`;
    expectTokens(code, 'r', [
      ['keyword', 'library'],
      ['operator', '<-'],
      ['function', 'data.frame'],
      ['number', '10'],
      ['function', 'c'],
      ['constant', 'TRUE'],
      ['constant', 'NA'],
      ['operator', '%>%'],
      ['function', 'filter'],
      ['operator', '%in%'],
      ['number', '1L'],
      ['number', '2.5e3'],
      ['comment', '# comment'],
    ]);
  });

  test('Perl: variables of every kind, and documentation', () => {
    const code = `use strict;
my %h = (a => 1); my @a = (1, 2); my $x = $h{a} % 2;
foreach my $k (keys %h) { print "$k\\n" if $#a > 0; }
=pod
doc's
=cut
sub add { return $_[0] + $Foo::bar; }`;
    expectTokens(code, 'perl', [
      ['keyword', 'use'],
      ['keyword', 'my'],
      ['variable', '%h'],
      ['variable', '@a'],
      ['variable', '$x'],
      ['variable', '$h'],
      ['operator', '%'],
      ['keyword', 'foreach'],
      ['variable', '$k'],
      ['keyword', 'keys'],
      ['string', '"$k\\n"'],
      ['variable', '$#a'],
      ['comment', '=pod'],
      ['comment', "doc's"],
      ['comment', '=cut'],
      ['keyword', 'sub'],
      ['function', 'add'],
      ['variable', '$_'],
      ['variable', '$Foo::bar'],
    ]);
  });

  test('Perl: here-documents, and the operators that quote', () => {
    const code = R`print <<"END", "\n";
it's $name
END
(my $t = $s) =~ s/'/\\'/g;
$t =~ tr/a-z"/A-Z'/;
my @w = qw(don't
  stop);
my $re = qr{["']{2}}x; $t =~ s{a"}{b}; my %h = (s => 1, y => 2);
print $h{s} if -s $file and $t =~ m/'/ and $' ne '';
print "ok";`;
    const found = tokens(code, 'perl');
    expect(found.filter(([kind]) => kind === 'string').map(([, text]) => text)).toEqual([
      '<<"END"',
      R`"\n"`,
      "it's $name",
      'END',
      R`s/'/\\'/g`,
      `tr/a-z"/A-Z'/`,
      "qw(don't",
      '  stop)',
      `qr{["']{2}}x`,
      's{a"}{b}',
      "m/'/",
      "''",
      '"ok"',
    ]);
    // A name alone is no operator, whatever it is called.
    expectTokens(code, 'perl', [
      ['plain', 's'],
      ['plain', 'y'],
      ['variable', "$'"],
    ]);
    expect(found.slice(-3)).toEqual([
      ['keyword', 'print'],
      ['string', '"ok"'],
      ['punctuation', ';'],
    ]);
  });

  test('shell: variables keep their colour in double quotes and lose it in single ones', () => {
    expect(tokens(`echo "Hello $NAME \${f%.txt} $1 \\$x" 'single $x' $HOME/bin $? \${#arr[@]}`, 'sh')).toEqual([
      ['keyword', 'echo'],
      ['string', '"Hello '],
      ['variable', '$NAME'],
      ['string', ' '],
      ['variable', '${f%.txt}'],
      ['string', ' '],
      ['variable', '$1'],
      ['string', ' \\$x"'],
      ['string', "'single $x'"],
      ['variable', '$HOME'],
      ['plain', '/bin'],
      ['variable', '$?'],
      ['variable', '${#arr[@]}'],
    ]);
  });

  test('shell: keywords, commands, assignments and comments', () => {
    const code = `#!/bin/bash
set -euo pipefail
NAME="world"; count=3
export PATH="$HOME/bin"
for f in *.txt; do
  cp "$f" backup/ # note
done
if [ -f "$1" ] && [[ $# -gt 0 ]]; then cd /tmp || exit 1; fi
arr=(a b c); mkdir -p src/{a,b} && npm install --save-dev foo#bar
function greet() { local who=$1; echo hi | tr a-z A-Z; }`;
    expectTokens(code, 'bash', [
      ['meta', '#!/bin/bash'],
      ['keyword', 'set'],
      ['variable', 'NAME'],
      ['string', '"world"'],
      ['variable', 'count'],
      ['number', '3'],
      ['keyword', 'export'],
      ['variable', 'PATH'],
      ['keyword', 'for'],
      ['keyword', 'in'],
      ['keyword', 'do'],
      ['function', 'cp'],
      ['comment', '# note'],
      ['keyword', 'done'],
      ['keyword', 'if'],
      ['punctuation', '['],
      ['punctuation', '[['],
      ['variable', '$#'],
      ['keyword', 'then'],
      ['keyword', 'cd'],
      ['operator', '||'],
      ['keyword', 'exit'],
      ['keyword', 'fi'],
      ['variable', 'arr'],
      ['function', 'mkdir'],
      ['plain', '-p src/{a,b}'],
      ['operator', '&&'],
      ['function', 'npm'],
      // A hash inside a word starts no comment.
      ['plain', 'install --save-dev foo#bar'],
      ['keyword', 'function'],
      ['function', 'greet'],
      ['keyword', 'local'],
      ['variable', 'who'],
      ['operator', '|'],
      ['function', 'tr'],
    ]);
  });

  test('shell: the patterns of a case, and a here-document', () => {
    const code = `case "$x" in
  start) run ;;
  *) echo no ;;
esac
cat <<EOF > out.txt
it's $NAME
EOF
echo 'after'`;
    expect(tokens(code, 'zsh')).toEqual([
      ['keyword', 'case'],
      ['string', '"'],
      ['variable', '$x'],
      ['string', '"'],
      ['keyword', 'in'],
      ['plain', 'start'],
      ['punctuation', ')'],
      ['function', 'run'],
      ['punctuation', ';;'],
      ['plain', '*'],
      ['punctuation', ')'],
      ['keyword', 'echo'],
      ['plain', 'no'],
      ['punctuation', ';;'],
      ['keyword', 'esac'],
      ['function', 'cat'],
      ['operator', '<<'],
      ['plain', 'EOF'],
      ['operator', '>'],
      ['plain', 'out.txt'],
      ['string', "it's $NAME"],
      ['plain', 'EOF'],
      ['keyword', 'echo'],
      ['string', "'after'"],
    ]);
  });

  test('shell: the patterns of a case may be several, in brackets, and inside a substitution', () => {
    const code = `case $1 in
  start|begin) x=$(date) ;;
  (stop) kill "$pid" ;;
  [0-9]*) n=$(case $2 in a) echo 1 ;; esac) ;;
esac
start`;
    const found = tokens(code, 'bash');
    expect(found.filter(([kind]) => kind === 'function' || kind === 'keyword')).toEqual([
      ['keyword', 'case'],
      ['keyword', 'in'],
      ['function', 'date'],
      ['keyword', 'kill'],
      ['keyword', 'case'],
      ['keyword', 'in'],
      ['keyword', 'echo'],
      ['keyword', 'esac'],
      ['keyword', 'esac'],
      ['function', 'start'],
    ]);
    expectTokens(code, 'bash', [
      ['plain', 'start'],
      ['plain', 'begin'],
      ['plain', 'stop'],
      ['plain', '[0-9]*'],
      ['plain', 'a'],
    ]);
  });

  test('shell: a here-string is no here-document', () => {
    expect(tokens('tr a-z A-Z <<< "hello world"\necho done\nls -la', 'bash')).toEqual([
      ['function', 'tr'],
      ['plain', 'a-z A-Z'],
      ['operator', '<<<'],
      ['string', '"hello world"'],
      ['keyword', 'echo'],
      ['plain', 'done'],
      ['function', 'ls'],
      ['plain', '-la'],
    ]);
    expect(kindsByLine('base64 -d <<< aGVsbG8=\necho after', 'sh')[1]).toEqual(['keyword', 'plain']);
    expect(kindsByLine('head -5 <<<x\necho ok', 'zsh')[1]).toEqual(['keyword', 'plain']);
  });

  test('shell: in arithmetic a shift is an operator, and words name no commands', () => {
    expect(tokens('flags=$(( flags | (1 << bit) ))\necho "$flags"\nexit 0', 'bash')).toEqual([
      ['variable', 'flags'],
      ['operator', '='],
      ['punctuation', '$(('],
      ['plain', 'flags'],
      ['operator', '|'],
      ['punctuation', '('],
      ['number', '1'],
      ['operator', '<<'],
      ['plain', 'bit'],
      ['punctuation', ')'],
      ['punctuation', '))'],
      ['keyword', 'echo'],
      ['string', '"'],
      ['variable', '$flags'],
      ['string', '"'],
      ['keyword', 'exit'],
      ['number', '0'],
    ]);
    expect(kindsByLine('x=$((1 << n))\necho after\nls -la | grep foo\ny=5', 'sh').slice(1)).toEqual([
      ['keyword', 'plain'],
      ['function', 'plain', 'operator', 'plain', 'function', 'plain'],
      ['variable', 'operator', 'number'],
    ]);
    const loop = tokens('for ((i = 0; i < n; i++)); do echo $i; done\nif (( n << 2 > 8 )); then exit; fi', 'bash');
    expect(loop.filter(([kind]) => kind === 'keyword' || kind === 'function' || kind === 'string')).toEqual([
      ['keyword', 'for'],
      ['keyword', 'do'],
      ['keyword', 'echo'],
      ['keyword', 'done'],
      ['keyword', 'if'],
      ['keyword', 'then'],
      ['keyword', 'exit'],
      ['keyword', 'fi'],
    ]);
    // Outside arithmetic the same signs announce a here-document, as they do in the shell itself.
    expect(kindsByLine('cat << EOF\n1 << 2\nEOF', 'sh')[1]).toEqual(['string']);
    // Its mark is no command, wherever it stands.
    expect(tokens("RUN <<EOF\necho 'hi'\nEOF", 'dockerfile')).toEqual([
      ['keyword', 'RUN'],
      ['operator', '<<'],
      ['plain', 'EOF'],
      ['string', "echo 'hi'"],
      ['plain', 'EOF'],
    ]);
  });

  test('shell: where a redirection goes names no command, nor does what follows a substitution', () => {
    expect(tokens('make 2>&1 | tee log\necho "err" >&2', 'bash')).toEqual([
      ['function', 'make'],
      ['number', '2'],
      ['operator', '>&'],
      ['number', '1'],
      ['operator', '|'],
      ['function', 'tee'],
      ['plain', 'log'],
      ['keyword', 'echo'],
      ['string', '"err"'],
      ['operator', '>&'],
      ['number', '2'],
    ]);
    expect(tokens('cmd &> /dev/null\nkill -9 $(pgrep foo) 2>/dev/null &\nwait', 'bash')).toEqual([
      ['function', 'cmd'],
      ['operator', '&>'],
      ['plain', '/dev/null'],
      ['keyword', 'kill'],
      ['number', '-9'],
      ['punctuation', '$('],
      ['function', 'pgrep'],
      ['plain', 'foo'],
      ['punctuation', ')'],
      ['number', '2'],
      ['operator', '>'],
      ['plain', '/dev/null'],
      ['operator', '&'],
      ['keyword', 'wait'],
    ]);
    const substituted = `docker run -v $(pwd):/app node:18 bash
echo $(whoami) done
tar czf b-$(date +%F).tgz src
echo ${TICK}date${TICK} done
export A=$(id -u) B=2`;
    const found = tokens(substituted, 'bash');
    expect(found.filter(([kind]) => kind === 'function' || kind === 'keyword')).toEqual([
      ['function', 'docker'],
      ['keyword', 'pwd'],
      ['keyword', 'echo'],
      ['function', 'whoami'],
      ['function', 'tar'],
      ['function', 'date'],
      ['keyword', 'echo'],
      ['function', 'date'],
      ['keyword', 'export'],
      ['function', 'id'],
    ]);
    expect(found.slice(-3)).toEqual([
      ['variable', 'B'],
      ['operator', '='],
      ['number', '2'],
    ]);
  });

  test('shell: a redirection may come before the command, and brackets may hold one', () => {
    expect(tokens('2>/dev/null rm -f x\n> out.txt\nexec 3>&1 >>log', 'sh')).toEqual([
      ['number', '2'],
      ['operator', '>'],
      ['plain', '/dev/null'],
      ['function', 'rm'],
      ['plain', '-f x'],
      ['operator', '>'],
      ['plain', 'out.txt'],
      ['keyword', 'exec'],
      ['number', '3'],
      ['operator', '>&'],
      ['number', '1'],
      ['operator', '>>'],
      ['plain', 'log'],
    ]);
    const found = tokens('(cd /tmp && ls) | wc -l\ncase $(uname) in\n  Linux) diff <(sort a) b ;;\nesac', 'sh');
    expect(found.filter(([kind]) => kind === 'function' || kind === 'keyword')).toEqual([
      ['keyword', 'cd'],
      ['function', 'ls'],
      ['function', 'wc'],
      ['keyword', 'case'],
      ['function', 'uname'],
      ['keyword', 'in'],
      ['function', 'diff'],
      ['function', 'sort'],
      ['keyword', 'esac'],
    ]);
  });

  test('a terminal session: prompts, commands and what they print', () => {
    const code = `$ npm install "left-pad"
added 1 package, and it's fine
$ echo one \\
  two
# not a comment: output`;
    for (const tag of ['console', 'shell-session']) {
      expect(tokens(code, tag)).toEqual([
        ['meta', '$'],
        ['function', 'npm'],
        ['plain', 'install'],
        ['string', '"left-pad"'],
        ['plain', "added 1 package, and it's fine"],
        ['meta', '$'],
        ['keyword', 'echo'],
        ['plain', 'one \\'],
        ['plain', 'two'],
        ['plain', '# not a comment: output'],
      ]);
    }
    // In a script a dollar sign at the start of a line is no prompt.
    expect(tokens('$ npm install', 'sh')[0]).not.toEqual(['meta', '$']);
  });

  test('PowerShell: variables, parameters, types and here-strings', () => {
    const code = `<# block
comment #>
param([string]$Name = "x")
Get-ChildItem -Path $env:TEMP -Recurse | Where-Object { $_.Length -gt 1kb -and $true } # c
$s = @"
here "$Name"
"@
IF ($null -eq $x) { Write-Host 'it''s' }`;
    expectTokens(code, 'powershell', [
      ['comment', '<# block'],
      ['comment', 'comment #>'],
      ['keyword', 'param'],
      ['type', '[string]'],
      ['variable', '$Name'],
      ['function', 'Get-ChildItem'],
      ['attribute', '-Path'],
      ['variable', '$env:TEMP'],
      ['attribute', '-Recurse'],
      ['function', 'Where-Object'],
      ['variable', '$_'],
      ['operator', '-gt'],
      ['number', '1kb'],
      ['operator', '-and'],
      ['constant', '$true'],
      ['comment', '# c'],
      ['string', '@"'],
      ['string', 'here "$Name"'],
      ['string', '"@'],
      ['keyword', 'IF'],
      ['constant', '$null'],
      ['operator', '-eq'],
      ['function', 'Write-Host'],
      ['string', "'it''s'"],
    ]);
  });

  test('SQL: keywords in any case', () => {
    const upper = tokens('SELECT name FROM users WHERE id IN (1, 2) ORDER BY name;', 'sql');
    const lower = tokens('select name from users where id in (1, 2) order by name;', 'sql');
    const mixed = tokens('Select name From users Where id In (1, 2) Order By name;', 'sql');
    const kinds = (found: Pair[]): TokenKind[] => found.map(([kind]) => kind);
    expect(kinds(lower)).toEqual(kinds(upper));
    expect(kinds(mixed)).toEqual(kinds(upper));
    expect(upper.filter(([kind]) => kind === 'keyword').map(([, text]) => text)).toEqual([
      'SELECT',
      'FROM',
      'WHERE',
      'IN',
      'ORDER',
      'BY',
    ]);
  });

  test('SQL: comments, strings, parameters, types and calls', () => {
    const code = `-- comment
select u.id, count(*) as n from Users u
WHERE u.name = 'O''Brien' AND u.note = 'two
lines' /* block */ AND u.age >= 18.5
LIMIT 10; INSERT INTO t (a) VALUES (@p, :name, $1, NULL, true);
CREATE TABLE x (id INT PRIMARY KEY, name varchar(255) NOT NULL, at TIMESTAMP::text);`;
    expectTokens(code, 'postgres', [
      ['comment', '-- comment'],
      ['keyword', 'select'],
      ['function', 'count'],
      ['keyword', 'as'],
      ['keyword', 'from'],
      // A table is no type, capital or not.
      ['plain', 'Users u'],
      ['string', "'O''Brien'"],
      ['keyword', 'AND'],
      ['string', "'two"],
      ['string', "lines'"],
      ['comment', '/* block */'],
      ['number', '18.5'],
      ['keyword', 'LIMIT'],
      ['keyword', 'INSERT'],
      ['keyword', 'VALUES'],
      ['variable', '@p'],
      ['variable', ':name'],
      ['variable', '$1'],
      ['constant', 'NULL'],
      ['constant', 'true'],
      ['keyword', 'CREATE'],
      ['keyword', 'TABLE'],
      ['type', 'INT'],
      ['keyword', 'PRIMARY'],
      ['type', 'varchar'],
      ['number', '255'],
      ['keyword', 'NOT'],
      ['type', 'TIMESTAMP'],
      ['type', 'text'],
    ]);
  });

  test('SQL: a backslash escapes a quote in MySQL, and in the E strings of PostgreSQL', () => {
    const mysql = R`INSERT INTO t VALUES ('O\'Brien', "a\"b", 'it''s'); # note
SELECT 2;
DROP TABLE t; -- gone`;
    expect(tokens(mysql, 'mysql')).toEqual([
      ['keyword', 'INSERT'],
      ['keyword', 'INTO'],
      ['plain', 't'],
      ['keyword', 'VALUES'],
      ['punctuation', '('],
      ['string', R`'O\'Brien'`],
      ['punctuation', ','],
      ['string', R`"a\"b"`],
      ['punctuation', ','],
      ['string', "'it''s'"],
      ['punctuation', ');'],
      ['comment', '# note'],
      ['keyword', 'SELECT'],
      ['number', '2'],
      ['punctuation', ';'],
      ['keyword', 'DROP'],
      ['keyword', 'TABLE'],
      ['plain', 't'],
      ['punctuation', ';'],
      ['comment', '-- gone'],
    ]);
    const postgres = R`SELECT E'a\'b', e'c\\', 'C:\';
SELECT 2;`;
    for (const tag of ['postgres', 'postgresql', 'sql']) {
      expectTokens(postgres, tag, [
        ['string', R`E'a\'b'`],
        ['string', R`e'c\\'`],
        ['string', R`'C:\'`],
      ]);
      expect(kindsByLine(postgres, tag)[1]).toEqual(['keyword', 'plain', 'number', 'punctuation']);
    }
    // Elsewhere a backslash is a character like any other, and a hash starts no comment.
    expect(tokens(R`SELECT 'C:\' AS p FROM #tmp;`, 'sqlite')).toEqual([
      ['keyword', 'SELECT'],
      ['string', R`'C:\'`],
      ['keyword', 'AS'],
      ['plain', 'p'],
      ['keyword', 'FROM'],
      ['operator', '#'],
      ['plain', 'tmp'],
      ['punctuation', ';'],
    ]);
    // What is the same in every dialect is read the same.
    const shared = "SELECT name, count(*) FROM users WHERE note = 'it''s' -- c\nLIMIT 10;";
    for (const tag of ['mysql', 'postgres', 'sqlite', 'plsql']) {
      expect(highlightCode(shared, tag)).toEqual(highlightCode(shared, 'sql'));
    }
  });

  test('MATLAB: a quote transposes after a value and opens text elsewhere', () => {
    const code = `%{
block's
%}
function out = add(a, b) % sum
  x = a' * b.'; s = 'it''s'; t = "str";
  out = [1 2; 3 4]'; y = x(1)' + {'c'};
end`;
    expectTokens(code, 'matlab', [
      ['comment', '%{'],
      ['comment', "block's"],
      ['comment', '%}'],
      ['keyword', 'function'],
      ['function', 'add'],
      ['comment', '% sum'],
      ['string', "'it''s'"],
      ['string', '"str"'],
      ['string', "'c'"],
      ['keyword', 'end'],
    ]);
    const found = tokens(code, 'octave');
    expect(found.filter(([kind]) => kind === 'string')).toHaveLength(3);
    // The value a function returns is not its name.
    expect(found).not.toContainEqual(['function', 'out']);
    expect(tokens("y = x' + 1", 'matlab')).toEqual([
      ['plain', 'y'],
      ['operator', '='],
      ['plain', 'x'],
      ['operator', "'"],
      ['operator', '+'],
      ['number', '1'],
    ]);
  });

  test('Julia: characters, transposes, symbols and macros', () => {
    const code = `struct Point{T<:Real} x::T end
function norm!(v::Vector{Float64})
    c = 'a'; t = v'; s = r"\\d+"; d = :sym; q = x ? :a : :b
    @show sum(v[1:end]) """triple
    quoted"""
    push!(v, 1.0f0, nothing)
end`;
    expectTokens(code, 'julia', [
      ['keyword', 'struct'],
      ['type', 'Point'],
      ['type', 'Real'],
      ['keyword', 'function'],
      ['function', 'norm!'],
      ['type', 'Vector'],
      ['type', 'Float64'],
      ['string', "'a'"],
      ['operator', "'"],
      ['string', 'r"\\d+"'],
      ['constant', ':sym'],
      ['constant', ':a'],
      ['constant', ':b'],
      ['meta', '@show'],
      ['function', 'sum'],
      ['keyword', 'end'],
      ['string', '"""triple'],
      ['string', '    quoted"""'],
      ['function', 'push!'],
      ['constant', 'nothing'],
    ]);
    // The colon of a range starts no symbol.
    expect(tokens('v[1:n]', 'jl')).not.toContainEqual(['constant', ':n']);
  });
});

// ------------------------------------------------------------ data and markup

describe('data and markup', () => {
  test('JSON: keys are properties, the same text as a value is a string', () => {
    expect(tokens('{ "name" : "name", "n": [-1.5e3, 0], "ok": true, "none": null, "a:b": "c:d" }', 'json')).toEqual([
      ['punctuation', '{'],
      ['property', '"name"'],
      ['punctuation', ':'],
      ['string', '"name"'],
      ['punctuation', ','],
      ['property', '"n"'],
      ['punctuation', ':'],
      ['punctuation', '['],
      ['number', '-1.5e3'],
      ['punctuation', ','],
      ['number', '0'],
      ['punctuation', '],'],
      ['property', '"ok"'],
      ['punctuation', ':'],
      ['constant', 'true'],
      ['punctuation', ','],
      ['property', '"none"'],
      ['punctuation', ':'],
      ['constant', 'null'],
      ['punctuation', ','],
      ['property', '"a:b"'],
      ['punctuation', ':'],
      ['string', '"c:d"'],
      ['punctuation', '}'],
    ]);
    // A key whose colon is on the next line is still a key; an escaped quote does not end a string.
    expect(tokens('"k"\n  : "v \\" w"', 'json')).toEqual([
      ['property', '"k"'],
      ['punctuation', ':'],
      ['string', '"v \\" w"'],
    ]);
  });

  test('JSON with comments, bare keys and single quotes', () => {
    const code = `{
  // line
  bare: 'single', /* block */ "x": Infinity, hex: 0xFF, half: .5,
}`;
    for (const tag of ['jsonc', 'json5']) {
      expectTokens(code, tag, [
        ['comment', '// line'],
        ['property', 'bare'],
        ['string', "'single'"],
        ['comment', '/* block */'],
        ['property', '"x"'],
        ['constant', 'Infinity'],
        ['property', 'hex'],
        ['number', '0xFF'],
        ['number', '.5'],
      ]);
    }
  });

  test('YAML: keys, values and comments', () => {
    const code = `%YAML 1.2
---
# comment
name: "Ink: board"   # trailing
version: 1.2
count: 42
enabled: yes
empty: ~
url: http://example.com/a#b
key with spaces: 'it''s'
"quoted key": plain text: with colon
...`;
    expect(tokens(code, 'yaml')).toEqual([
      ['meta', '%YAML 1.2'],
      ['meta', '---'],
      ['comment', '# comment'],
      ['property', 'name'],
      ['punctuation', ':'],
      ['string', '"Ink: board"'],
      ['comment', '# trailing'],
      ['property', 'version'],
      ['punctuation', ':'],
      ['number', '1.2'],
      ['property', 'count'],
      ['punctuation', ':'],
      ['number', '42'],
      ['property', 'enabled'],
      ['punctuation', ':'],
      ['constant', 'yes'],
      ['property', 'empty'],
      ['punctuation', ':'],
      ['constant', '~'],
      ['property', 'url'],
      ['punctuation', ':'],
      ['plain', 'http://example.com/a#b'],
      ['property', 'key with spaces'],
      ['punctuation', ':'],
      ['string', "'it''s'"],
      ['property', '"quoted key"'],
      ['punctuation', ':'],
      ['plain', 'plain text: with colon'],
      ['meta', '...'],
    ]);
  });

  test('YAML: lists, anchors, tags, flow collections and blocks of text', () => {
    const code = `base: &base
  a: 1
copy: *base
tag: !!str 12
list:
  - one
  - name: two
    run: |
      echo "hi: there"
      # not a comment

      key: not a key
    next: [a, 1, "b", {k: true}]
folded: >-
  text
done: true`;
    expect(tokens(code, 'yml')).toEqual([
      ['property', 'base'],
      ['punctuation', ':'],
      ['meta', '&base'],
      ['property', 'a'],
      ['punctuation', ':'],
      ['number', '1'],
      ['property', 'copy'],
      ['punctuation', ':'],
      ['meta', '*base'],
      ['property', 'tag'],
      ['punctuation', ':'],
      ['meta', '!!str'],
      ['number', '12'],
      ['property', 'list'],
      ['punctuation', ':'],
      ['punctuation', '-'],
      ['plain', 'one'],
      ['punctuation', '-'],
      ['property', 'name'],
      ['punctuation', ':'],
      ['plain', 'two'],
      ['property', 'run'],
      ['punctuation', ':'],
      ['operator', '|'],
      ['string', 'echo "hi: there"'],
      ['string', '# not a comment'],
      ['string', 'key: not a key'],
      ['property', 'next'],
      ['punctuation', ':'],
      ['punctuation', '['],
      ['plain', 'a'],
      ['punctuation', ','],
      ['number', '1'],
      ['punctuation', ','],
      ['string', '"b"'],
      ['punctuation', ','],
      ['punctuation', '{'],
      ['property', 'k'],
      ['punctuation', ':'],
      ['constant', 'true'],
      ['punctuation', '}]'],
      ['property', 'folded'],
      ['punctuation', ':'],
      ['operator', '>-'],
      ['string', 'text'],
      ['property', 'done'],
      ['punctuation', ':'],
      ['constant', 'true'],
    ]);
  });

  test('YAML: anchors, aliases and tags inside a flow collection', () => {
    const code = 'merged:\n  <<: [*base, *other]\n  one: *base\nmap: {<<: *base, k: !tag v, l: &x 1}';
    expect(tokens(code, 'yaml')).toEqual([
      ['property', 'merged'],
      ['punctuation', ':'],
      ['property', '<<'],
      ['punctuation', ':'],
      ['punctuation', '['],
      ['meta', '*base'],
      ['punctuation', ','],
      ['meta', '*other'],
      ['punctuation', ']'],
      ['property', 'one'],
      ['punctuation', ':'],
      ['meta', '*base'],
      ['property', 'map'],
      ['punctuation', ':'],
      ['punctuation', '{'],
      ['property', '<<'],
      ['punctuation', ':'],
      ['meta', '*base'],
      ['punctuation', ','],
      ['property', 'k'],
      ['punctuation', ':'],
      ['meta', '!tag'],
      ['plain', 'v'],
      ['punctuation', ','],
      ['property', 'l'],
      ['punctuation', ':'],
      ['meta', '&x'],
      ['number', '1'],
      ['punctuation', '}'],
    ]);
  });

  test('TOML: tables are headings, keys are properties', () => {
    const code = `# comment
title = "TOML" # trailing
[owner.info]
name = 'Tom\\'
dob = 1979-05-27T07:32:00-08:00
"quoted key" = 1_000
site."a.b" = +inf
[[servers]]
ports = [ 8001, 8002.5 ]
inline = { x = 1, y = true }
multi = """
line [not a table]
"""
nested = [
  [1, 2],
]`;
    expect(tokens(code, 'toml')).toEqual([
      ['comment', '# comment'],
      ['property', 'title'],
      ['operator', '='],
      ['string', '"TOML"'],
      ['comment', '# trailing'],
      ['heading', '[owner.info]'],
      ['property', 'name'],
      ['operator', '='],
      ['string', "'Tom\\'"],
      ['property', 'dob'],
      ['operator', '='],
      ['number', '1979-05-27T07:32:00-08:00'],
      ['property', '"quoted key"'],
      ['operator', '='],
      ['number', '1_000'],
      ['property', 'site."a.b"'],
      ['operator', '='],
      ['number', '+inf'],
      ['heading', '[[servers]]'],
      ['property', 'ports'],
      ['operator', '='],
      ['punctuation', '['],
      ['number', '8001'],
      ['punctuation', ','],
      ['number', '8002.5'],
      ['punctuation', ']'],
      ['property', 'inline'],
      ['operator', '='],
      ['punctuation', '{'],
      ['property', 'x'],
      ['operator', '='],
      ['number', '1'],
      ['punctuation', ','],
      ['property', 'y'],
      ['operator', '='],
      ['constant', 'true'],
      ['punctuation', '}'],
      ['property', 'multi'],
      ['operator', '='],
      ['string', '"""'],
      ['string', 'line [not a table]'],
      ['string', '"""'],
      ['property', 'nested'],
      ['operator', '='],
      ['punctuation', '['],
      ['punctuation', '['],
      ['number', '1'],
      ['punctuation', ','],
      ['number', '2'],
      ['punctuation', '],'],
      ['punctuation', ']'],
    ]);
  });

  test('INI and files of KEY=value pairs', () => {
    const code = `; comment
# another
[section "sub"] # trailing
key = value with spaces ; trailing
port=8080
enabled = true
name = "quoted # not a comment" # c
path: /usr/bin
listen 127.0.0.1:80;`;
    expect(tokens(code, 'ini')).toEqual([
      ['comment', '; comment'],
      ['comment', '# another'],
      ['heading', '[section "sub"]'],
      ['comment', '# trailing'],
      ['property', 'key'],
      ['operator', '='],
      ['plain', 'value with spaces'],
      ['comment', '; trailing'],
      ['property', 'port'],
      ['operator', '='],
      ['number', '8080'],
      ['property', 'enabled'],
      ['operator', '='],
      ['constant', 'true'],
      ['property', 'name'],
      ['operator', '='],
      ['string', '"quoted # not a comment"'],
      ['comment', '# c'],
      ['property', 'path'],
      ['operator', ':'],
      ['plain', '/usr/bin'],
      ['plain', 'listen 127.0.0.1:80;'],
    ]);
    expect(tokens('export API_URL=https://x.io/#frag\nDEBUG=false', 'dotenv')).toEqual([
      ['keyword', 'export'],
      ['property', 'API_URL'],
      ['operator', '='],
      ['plain', 'https://x.io/#frag'],
      ['property', 'DEBUG'],
      ['operator', '='],
      ['constant', 'false'],
    ]);
  });

  test('HTML: tags, attributes, entities and comments', () => {
    const code = `<!DOCTYPE html>
<!-- a
comment -->
<body class=main data-x='1' hidden>
  <p>Tom &amp; Jerry &#x20; a < b &nope</p><br/>
  <input disabled value="x>y" />
</body>`;
    expect(tokens(code, 'html')).toEqual([
      ['meta', '<!DOCTYPE html>'],
      ['comment', '<!-- a'],
      ['comment', 'comment -->'],
      ['punctuation', '<'],
      ['tag', 'body'],
      ['attribute', 'class'],
      ['operator', '='],
      ['string', 'main'],
      ['attribute', 'data-x'],
      ['operator', '='],
      ['string', "'1'"],
      ['attribute', 'hidden'],
      ['punctuation', '>'],
      ['punctuation', '<'],
      ['tag', 'p'],
      ['punctuation', '>'],
      ['plain', 'Tom'],
      ['constant', '&amp;'],
      ['plain', 'Jerry'],
      ['constant', '&#x20;'],
      ['plain', 'a < b &nope'],
      ['punctuation', '</'],
      ['tag', 'p'],
      ['punctuation', '><'],
      ['tag', 'br'],
      ['punctuation', '/>'],
      ['punctuation', '<'],
      ['tag', 'input'],
      ['attribute', 'disabled'],
      ['attribute', 'value'],
      ['operator', '='],
      ['string', '"x>y"'],
      ['punctuation', '/>'],
      ['punctuation', '</'],
      ['tag', 'body'],
      ['punctuation', '>'],
    ]);
  });

  test('HTML: scripts and style sheets are read in their own languages', () => {
    const code = `<style>body { color: #fff; }</style>
<script type="module">const a = '</div>'; // c
let b = a < 1;</SCRIPT><p>text</p>
<script lang="ts">let n: number = 1</script><script type="application/json">{"k": 1}</script>`;
    expectTokens(code, 'vue', [
      ['tag', 'style'],
      ['property', 'color'],
      ['number', '#fff'],
      ['tag', 'script'],
      ['keyword', 'const'],
      ['string', "'</div>'"],
      ['comment', '// c'],
      ['keyword', 'let'],
      ['tag', 'SCRIPT'],
      ['tag', 'p'],
      ['plain', 'text'],
      ['type', 'number'],
      ['property', '"k"'],
    ]);
  });

  test('XML: namespaces, processing instructions and character data', () => {
    const code = `<?xml version="1.0"?>
<ns:root xmlns:ns="urn:x"><![CDATA[ <raw> & ]]><a.b-c attr="two
lines"/></ns:root>`;
    expect(tokens(code, 'xml')).toEqual([
      ['meta', '<?xml version="1.0"?>'],
      ['punctuation', '<'],
      ['tag', 'ns:root'],
      ['attribute', 'xmlns:ns'],
      ['operator', '='],
      ['string', '"urn:x"'],
      ['punctuation', '>'],
      ['meta', '<![CDATA['],
      ['plain', '<raw> &'],
      ['meta', ']]>'],
      ['punctuation', '<'],
      ['tag', 'a.b-c'],
      ['attribute', 'attr'],
      ['operator', '='],
      ['string', '"two'],
      ['string', 'lines"'],
      ['punctuation', '/></'],
      ['tag', 'ns:root'],
      ['punctuation', '>'],
    ]);
    expectTokens('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>', 'svg', [
      ['tag', 'svg'],
      ['attribute', 'viewBox'],
      ['string', '"0 0 1 1"'],
      ['tag', 'path'],
    ]);
  });

  test('CSS: properties, values and the selectors that look like them', () => {
    const code = `@import "base.css";
:root { --gap: 4px; }
.card, a:hover > li::before {
  color: #FFF !important; /* note */
  margin: -0.5em 10% calc(100% - var(--gap));
  background: url(http://x.io/a.png) no-repeat, url("b.png");
  transition: opacity .3s,
    transform 1s
}
@media (min-width: 600px) { #main { display: none } }`;
    expect(tokens(code, 'css')).toEqual([
      ['keyword', '@import'],
      ['string', '"base.css"'],
      ['punctuation', ';'],
      ['punctuation', ':'],
      ['plain', 'root'],
      ['punctuation', '{'],
      ['property', '--gap'],
      ['punctuation', ':'],
      ['number', '4px'],
      ['punctuation', ';'],
      ['punctuation', '}'],
      ['plain', '.card'],
      ['punctuation', ','],
      ['plain', 'a'],
      ['punctuation', ':'],
      ['plain', 'hover'],
      ['operator', '>'],
      ['plain', 'li'],
      ['punctuation', '::'],
      ['plain', 'before'],
      ['punctuation', '{'],
      ['property', 'color'],
      ['punctuation', ':'],
      ['number', '#FFF'],
      ['keyword', '!important'],
      ['punctuation', ';'],
      ['comment', '/* note */'],
      ['property', 'margin'],
      ['punctuation', ':'],
      ['number', '-0.5em'],
      ['number', '10%'],
      ['function', 'calc'],
      ['punctuation', '('],
      ['number', '100%'],
      ['plain', '-'],
      ['function', 'var'],
      ['punctuation', '('],
      ['variable', '--gap'],
      ['punctuation', '));'],
      ['property', 'background'],
      ['punctuation', ':'],
      ['function', 'url'],
      ['punctuation', '('],
      ['string', 'http://x.io/a.png'],
      ['punctuation', ')'],
      ['plain', 'no-repeat'],
      ['punctuation', ','],
      ['function', 'url'],
      ['punctuation', '('],
      ['string', '"b.png"'],
      ['punctuation', ');'],
      ['property', 'transition'],
      ['punctuation', ':'],
      ['plain', 'opacity'],
      ['number', '.3s'],
      ['punctuation', ','],
      ['plain', 'transform'],
      ['number', '1s'],
      ['punctuation', '}'],
      ['keyword', '@media'],
      ['punctuation', '('],
      ['property', 'min-width'],
      ['punctuation', ':'],
      ['number', '600px'],
      ['punctuation', ')'],
      ['punctuation', '{'],
      ['plain', '#main'],
      ['punctuation', '{'],
      ['property', 'display'],
      ['punctuation', ':'],
      ['plain', 'none'],
      ['punctuation', '}'],
      ['punctuation', '}'],
    ]);
  });

  test('SCSS, Sass and Less: variables, line comments and nested rules', () => {
    const scss = `$accent: #ff00aa; // note
.a { &:hover { color: $accent; } b:focus { width: 1px } @include mix($accent); }`;
    expectTokens(scss, 'scss', [
      ['variable', '$accent'],
      ['number', '#ff00aa'],
      ['comment', '// note'],
      ['operator', '&'],
      ['property', 'color'],
      ['property', 'width'],
      ['keyword', '@include'],
      ['function', 'mix'],
    ]);
    // A nested selector with a pseudo-class is no declaration.
    expect(tokens(scss, 'scss')).not.toContainEqual(['property', 'b']);
    expectTokens('.a\n  color: red\n  width: 10px', 'sass', [
      ['property', 'color'],
      ['property', 'width'],
      ['number', '10px'],
    ]);
    expectTokens('@color: #333;\n.a { color: @color; width: (@w + 1px); }', 'less', [
      ['variable', '@color'],
      ['number', '#333'],
      ['property', 'color'],
      ['variable', '@w'],
    ]);
  });

  test('CSS: what ends a statement tells a declaration from a selector', () => {
    // A brace in a string opens no block.
    expectTokens('.a::before { content: "{"; color: red; }', 'css', [
      ['property', 'content'],
      ['string', '"{"'],
      ['property', 'color'],
    ]);
    expectTokens('.a { background: url("@{base}/x.png"); width: ~"@{w}px"; color: red; }', 'less', [
      ['property', 'background'],
      ['property', 'width'],
      ['property', 'color'],
    ]);
    // A block may open on the line after its selector.
    for (const code of ['a:hover\n{\n  color: #abc;\n}', 'li:nth-child(2n+1)\n\n  /* note */\n{ color: #abc }']) {
      const found = tokens(code, 'css');
      expect(found[0][0]).toBe('plain');
      expect(found).not.toContainEqual(['property', found[0][1]]);
      expect(found).toContainEqual(['property', 'color']);
      expect(found).toContainEqual(['number', '#abc']);
    }
    // In a selector the same text is no colour, and no variable.
    expect(tokens('a:not(#abc) { color: #abc }', 'css').slice(0, 6)).toEqual([
      ['plain', 'a'],
      ['punctuation', ':'],
      ['function', 'not'],
      ['punctuation', '('],
      ['plain', '#abc'],
      ['punctuation', ')'],
    ]);
    // A declaration ends with its line where nothing else ends it, as in Sass.
    expect(kindsByLine('.a\n  margin: 0 #abc\n  width: 1px', 'sass')[1]).toEqual([
      'plain',
      'property',
      'punctuation',
      'plain',
      'number',
      'plain',
      'number',
    ]);
  });

  test('SCSS and Less: a value put into the text opens no block', () => {
    expectTokens('.a { width: #{$w}px; .b-#{$n} { color: #fff } }', 'scss', [
      ['property', 'width'],
      ['punctuation', '#{'],
      ['variable', '$w'],
      ['variable', '$n'],
      ['property', 'color'],
      ['number', '#fff'],
    ]);
    expect(tokens('a:nth-child(#{$n}) { color: red }', 'scss')[0]).toEqual(['plain', 'a']);
    expectTokens('.@{name}-x { color: red; b: @{c} }', 'less', [
      ['punctuation', '@{'],
      ['property', 'color'],
      ['property', 'b'],
    ]);
  });

  test('Markdown: headings, lists, quotes, rules and code', () => {
    const code = `# Title *here*
Some *text* with ${TICK}code${TICK} and ${TICK}${TICK}a ${TICK} b${TICK}${TICK} and \\${TICK}not.
> quote ${TICK}q${TICK}
- item one
* [ ] todo
12. numbered
---
Setext
======
####### seven is no heading
#hashtag
after ${TICK}unclosed`;
    expect(tokens(code, 'markdown')).toEqual([
      ['heading', '# Title *here*'],
      ['plain', 'Some *text* with'],
      ['string', `${TICK}code${TICK}`],
      ['plain', 'and'],
      ['string', `${TICK}${TICK}a ${TICK} b${TICK}${TICK}`],
      ['plain', `and \\${TICK}not.`],
      ['punctuation', '>'],
      ['plain', 'quote'],
      ['string', `${TICK}q${TICK}`],
      ['punctuation', '-'],
      ['plain', 'item one'],
      ['punctuation', '*'],
      ['punctuation', '[ ]'],
      ['plain', 'todo'],
      ['punctuation', '12.'],
      ['plain', 'numbered'],
      ['punctuation', '---'],
      ['plain', 'Setext'],
      ['heading', '======'],
      ['plain', '####### seven is no heading'],
      ['plain', '#hashtag'],
      ['plain', `after ${TICK}unclosed`],
    ]);
  });

  test('Markdown: fenced code is a string up to the fence that closes it', () => {
    const fence = TICK.repeat(3);
    const code = `text\n${fence}ts\n# not a heading\n- not a list\n~~~\n${fence}${TICK}\n# heading\n~~~\n${fence}\n~~~`;
    expect(kindsByLine(code, 'md')).toEqual([
      ['plain'],
      ['string'],
      ['string'],
      ['string'],
      ['string'],
      ['string'],
      ['heading'],
      ['string'],
      ['string'],
      ['string'],
    ]);
  });

  test('diff: every line is of one kind', () => {
    const code = `diff --git a/x b/x
index 1..2 100644
--- a/x
+++ b/x
@@ -1,3 +1,3 @@ fn main()
 context "x"
-removed
+added

\\ No newline at end of file`;
    for (const tag of ['diff', 'patch']) {
      expect(highlightCode(code, tag).map((line) => line.map((token) => token.kind))).toEqual([
        ['meta'],
        ['meta'],
        ['meta'],
        ['meta'],
        ['heading'],
        ['plain'],
        ['deleted'],
        ['inserted'],
        [],
        ['meta'],
      ]);
    }
    expect(tokens('+a\n-b', 'diff')).toEqual([
      ['inserted', '+a'],
      ['deleted', '-b'],
    ]);
  });

  test('Dockerfile: instructions, and the commands some of them take', () => {
    const code = `# syntax=docker/dockerfile:1
FROM node:18-alpine AS build
ARG VERSION=1.0
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
run apt-get update && \\
    apt-get install -y curl "x $VERSION" # c
EXPOSE 8080
CMD ["node", "server.js"]`;
    expect(tokens(code, 'dockerfile')).toEqual([
      ['comment', '# syntax=docker/dockerfile:1'],
      ['keyword', 'FROM'],
      ['plain', 'node:18-alpine'],
      ['keyword', 'AS'],
      ['plain', 'build'],
      ['keyword', 'ARG'],
      ['variable', 'VERSION'],
      ['operator', '='],
      ['number', '1.0'],
      ['keyword', 'ENV'],
      ['variable', 'NODE_ENV'],
      ['operator', '='],
      ['plain', 'production'],
      ['keyword', 'COPY'],
      ['plain', '--from=build /app/dist ./dist'],
      ['keyword', 'run'],
      ['function', 'apt-get'],
      ['plain', 'update'],
      ['operator', '&&'],
      ['plain', '\\'],
      ['function', 'apt-get'],
      ['plain', 'install -y curl'],
      ['string', '"x '],
      ['variable', '$VERSION'],
      ['string', '"'],
      ['comment', '# c'],
      ['keyword', 'EXPOSE'],
      ['number', '8080'],
      ['keyword', 'CMD'],
      ['punctuation', '['],
      ['string', '"node"'],
      ['plain', ','],
      ['string', '"server.js"'],
      ['punctuation', ']'],
    ]);
    // In a shell script the same words are commands like any other.
    expect(tokens('FROM x', 'sh')[0]).toEqual(['function', 'FROM']);
  });

  test('Makefile: targets, variables, directives and recipes', () => {
    const code = `# comment
CC := gcc
CFLAGS += -Wall -DNAME='"x"' \\
  -O2 -DX=1
.PHONY: all clean
all: $(TARGET) lib.a
$(TARGET): $(OBJS)
\t$(CC) -o $@ $^ # link
\t@echo "done $(MSG) $$HOME"
ifeq ($(OS),Windows_NT)
include config.mk
endif
export PATH := $(PATH):bin`;
    expect(tokens(code, 'makefile')).toEqual([
      ['comment', '# comment'],
      ['variable', 'CC'],
      ['operator', ':='],
      ['plain', 'gcc'],
      ['variable', 'CFLAGS'],
      ['operator', '+='],
      ['plain', '-Wall -DNAME='],
      ['string', `'"x"'`],
      ['plain', '\\'],
      // A line joined to the one before is no statement of its own.
      ['plain', '-O2 -DX=1'],
      ['keyword', '.PHONY'],
      ['punctuation', ':'],
      ['plain', 'all clean'],
      ['function', 'all'],
      ['punctuation', ':'],
      ['variable', '$(TARGET)'],
      ['plain', 'lib.a'],
      ['variable', '$(TARGET)'],
      ['punctuation', ':'],
      ['variable', '$(OBJS)'],
      ['variable', '$(CC)'],
      ['plain', '-o'],
      ['variable', '$@'],
      ['variable', '$^'],
      ['comment', '# link'],
      ['plain', '@echo'],
      ['string', '"done '],
      ['variable', '$(MSG)'],
      ['string', ' '],
      ['variable', '$$HOME'],
      ['string', '"'],
      ['keyword', 'ifeq'],
      ['plain', '('],
      ['variable', '$(OS)'],
      ['plain', ',Windows_NT)'],
      ['keyword', 'include'],
      ['plain', 'config.mk'],
      ['keyword', 'endif'],
      ['keyword', 'export'],
      ['variable', 'PATH'],
      ['operator', ':='],
      ['variable', '$(PATH)'],
      ['plain', ':bin'],
    ]);
  });

  test('CMake: commands, variables, comments and strings', () => {
    const code = `cmake_minimum_required(VERSION 3.20)
# comment
#[[ block
comment ]]
if(NOT DEFINED FOO)
  set(SRC main.cpp "\${CMAKE_SOURCE_DIR}/a
b.cpp" \${EXTRA})
endif()
target_link_libraries(app PRIVATE $<TARGET_FILE:lib> $ENV{HOME})`;
    expect(tokens(code, 'cmake')).toEqual([
      ['function', 'cmake_minimum_required'],
      ['punctuation', '('],
      ['constant', 'VERSION'],
      ['number', '3.20'],
      ['punctuation', ')'],
      ['comment', '# comment'],
      ['comment', '#[[ block'],
      ['comment', 'comment ]]'],
      ['keyword', 'if'],
      ['punctuation', '('],
      ['constant', 'NOT'],
      ['constant', 'DEFINED'],
      ['constant', 'FOO'],
      ['punctuation', ')'],
      ['function', 'set'],
      ['punctuation', '('],
      ['constant', 'SRC'],
      ['plain', 'main.cpp'],
      ['string', '"${CMAKE_SOURCE_DIR}/a'],
      ['string', 'b.cpp"'],
      ['variable', '${EXTRA}'],
      ['punctuation', ')'],
      ['keyword', 'endif'],
      ['punctuation', '()'],
      ['function', 'target_link_libraries'],
      ['punctuation', '('],
      ['plain', 'app'],
      ['constant', 'PRIVATE'],
      ['variable', '$<TARGET_FILE:lib>'],
      ['variable', '$ENV{HOME}'],
      ['punctuation', ')'],
    ]);
  });

  test('LaTeX: commands, comments, braces and math', () => {
    const code = `\\documentclass[12pt]{article} % comment
\\begin{align*}
Price: \\$5 and 50\\% of $E = mc^2$ & more_x
$$\\int_0^1 x\\,dx
= 1$$ \\\\
\\end{align*}`;
    expect(tokens(code, 'latex')).toEqual([
      ['keyword', '\\documentclass'],
      ['punctuation', '['],
      ['plain', '12pt'],
      ['punctuation', ']{'],
      ['plain', 'article'],
      ['punctuation', '}'],
      ['comment', '% comment'],
      ['keyword', '\\begin'],
      ['punctuation', '{'],
      ['type', 'align*'],
      ['punctuation', '}'],
      ['plain', 'Price:'],
      ['keyword', '\\$'],
      ['plain', '5 and 50'],
      ['keyword', '\\%'],
      ['plain', 'of'],
      ['string', '$E = mc^2$'],
      ['operator', '&'],
      ['plain', 'more'],
      ['operator', '_'],
      ['plain', 'x'],
      ['string', '$$\\int_0^1 x\\,dx'],
      ['string', '= 1$$'],
      ['keyword', '\\\\'],
      ['keyword', '\\end'],
      ['punctuation', '{'],
      ['type', 'align*'],
      ['punctuation', '}'],
    ]);
    expect(tokens('\\textbf{x}', 'tex')[0]).toEqual(['keyword', '\\textbf']);
  });

  test('LaTeX: a dollar sign that nothing closes in its paragraph opens no math', () => {
    const code = R`\begin{verbatim}
$ make install
\end{verbatim}
Text \textbf{after} the block.
% comment`;
    expect(tokens(code, 'latex')).toEqual([
      ['keyword', R`\begin`],
      ['punctuation', '{'],
      ['type', 'verbatim'],
      ['punctuation', '}'],
      ['plain', '$ make install'],
      ['keyword', R`\end`],
      ['punctuation', '{'],
      ['type', 'verbatim'],
      ['punctuation', '}'],
      ['plain', 'Text'],
      ['keyword', R`\textbf`],
      ['punctuation', '{'],
      ['plain', 'after'],
      ['punctuation', '}'],
      ['plain', 'the block.'],
      ['comment', '% comment'],
    ]);
    expect(kindsByLine('price is $5 only\n\nnext $x$ line', 'latex')).toEqual([
      ['plain'],
      [],
      ['plain', 'string', 'plain'],
    ]);
    expect(kindsByLine('costs $$5 and\nnext line', 'tex')).toEqual([['plain'], ['plain']]);
    // Nothing in a listing is LaTeX, however many signs it holds.
    const listing = R`\begin{lstlisting}[language=bash]
$ echo "50%" > file_1
$ cat file_1 % no comment
\end{lstlisting}
$x$ % comment`;
    expect(tokens(listing, 'latex')).toEqual([
      ['keyword', R`\begin`],
      ['punctuation', '{'],
      ['type', 'lstlisting'],
      ['punctuation', '}'],
      ['plain', '[language=bash]'],
      ['plain', '$ echo "50%" > file_1'],
      ['plain', '$ cat file_1 % no comment'],
      ['keyword', R`\end`],
      ['punctuation', '{'],
      ['type', 'lstlisting'],
      ['punctuation', '}'],
      ['string', '$x$'],
      ['comment', '% comment'],
    ]);
    expect(kindsByLine('\\begin{verbatim}\n$ never closed\n% text', 'latex').slice(1)).toEqual([['plain'], ['plain']]);
    // Math may run over lines, hold an environment of its own, and a comment with a dollar sign in it.
    const math = R`$a % $
\begin{pmatrix} b \end{pmatrix}$ c`;
    expect(tokens(math, 'latex')).toEqual([
      ['string', '$a % $'],
      ['string', R`\begin{pmatrix} b \end{pmatrix}$`],
      ['plain', 'c'],
    ]);
  });
});

// -------------------------------------------------------------------- numbers

describe('numbers', () => {
  test.each([
    ['c', '42'],
    ['c', '0xFFul'],
    ['c', '0b1010'],
    ['c', '017'],
    ['c', '3.14f'],
    ['c', '1e10'],
    ['c', '1.5e-3'],
    ['c', '6.02E+23L'],
    ['c', '0x1p-3'],
    ['cpp', "1'000'000"],
    ['cpp', "0xDEAD'BEEF"],
    ['rust', '1_000_000u64'],
    ['rust', '0o777'],
    ['rust', '2.5f32'],
    ['js', '10n'],
    ['js', '0xffn'],
    ['js', '.5'],
    ['java', '100L'],
    ['java', '1_000.5d'],
    ['python', '1e-3j'],
    ['go', '0x1F'],
    ['swift', '0b1111_0000'],
    ['kotlin', '100uL'],
    ['css', '1.5em'],
    ['css', '50%'],
    ['glsl', '1.'],
    ['glsl', '1.f'],
    ['glsl', '1.e3'],
    ['cpp', '2.f'],
    ['cpp', '3.e5'],
    ['cpp', '4.L'],
    ['java', '5.d'],
    ['python', '1.'],
    ['python', '3.e-2'],
    ['python', '1.j'],
    ['js', '1.E+3'],
  ])('in %s, %s is one number', (tag, number) => {
    expect(tokens(`x = ${number};`, tag)).toContainEqual(['number', number]);
    expect(tokens(`x = ${number};`, tag).filter(([kind]) => kind === 'number')).toHaveLength(1);
  });

  test('a number ends where a range, a member or an operator starts', () => {
    expect(tokens('1..10', 'rust')).toEqual([
      ['number', '1'],
      ['punctuation', '..'],
      ['number', '10'],
    ]);
    expect(tokens('1.max(2)', 'rust')).toEqual([
      ['number', '1'],
      ['punctuation', '.'],
      ['function', 'max'],
      ['punctuation', '('],
      ['number', '2'],
      ['punctuation', ')'],
    ]);
    expect(tokens('1+2-3e4+0xE+1', 'js').filter(([kind]) => kind === 'number')).toEqual([
      ['number', '1'],
      ['number', '2'],
      ['number', '3e4'],
      ['number', '0xE'],
      ['number', '1'],
    ]);
    // An index after a dot is a number, a digit inside a name is not.
    expect(tokens('t.0 + x1', 'rust')).toEqual([
      ['plain', 't'],
      ['punctuation', '.'],
      ['number', '0'],
      ['operator', '+'],
      ['plain', 'x1'],
    ]);
    // An apostrophe separates digits in C++ only.
    expect(tokens("f(1'a')", 'rust').filter(([kind]) => kind === 'number')).toEqual([['number', '1']]);
  });

  test('a number may end in its decimal point', () => {
    const numbers = (code: string, tag: string): string[] =>
      tokens(code, tag)
        .filter(([kind]) => kind === 'number')
        .map(([, text]) => text);
    expect(numbers('vec3 c = vec3(1., 0., .5) * 2./3.;', 'glsl')).toEqual(['1.', '0.', '.5', '2.', '3.']);
    expect(numbers('x = 1. + 2.\nw = [1., 2.e-3]', 'python')).toEqual(['1.', '2.', '1.', '2.e-3']);
    // A point that a name or another point follows belongs to what follows.
    expect(tokens('16.dp + 1.exp() + 5.downto(1) + 3.f(x)', 'kotlin').filter(([kind]) => kind !== 'operator')).toEqual([
      ['number', '16'],
      ['punctuation', '.'],
      ['plain', 'dp'],
      ['number', '1'],
      ['punctuation', '.'],
      ['function', 'exp'],
      ['punctuation', '()'],
      ['number', '5'],
      ['punctuation', '.'],
      ['function', 'downto'],
      ['punctuation', '('],
      ['number', '1'],
      ['punctuation', ')'],
      ['number', '3'],
      ['punctuation', '.'],
      ['function', 'f'],
      ['punctuation', '('],
      ['plain', 'x'],
      ['punctuation', ')'],
    ]);
    expect(numbers('1...5 + 1..toString()', 'js')).toEqual(['1', '5', '1']);
  });
});

// ------------------------------------------------------------------ languages

describe('language tags', () => {
  test.each(CANONICAL)('%s and the other tags it goes by are known', (tag) => {
    const code = `${NASTY}\n$ echo "x"\n`;
    const coloured = (name: string): boolean =>
      highlightCode(code, name)
        .flat()
        .some((token) => token.kind !== 'plain');
    for (const alias of TAGS[tag]) {
      expect(languageLabel(alias)).toEqual(expect.any(String));
      // A dialect reads some of the sample in its own way; what it shares with its language is tested with SQL.
      if (DIALECTS.includes(alias)) expect(coloured(alias)).toBe(true);
      else expect(highlightCode(code, alias)).toEqual(highlightCode(code, tag));
    }
    expect(languageLabel(tag)).toEqual(expect.any(String));
    // Something in the sample has a colour, unless the language is plain text.
    expect(coloured(tag)).toBe(tag !== 'text');
  });

  test('case, blanks around the tag and a leading dot do not matter', () => {
    const code = 'const a: number = 1;';
    const expected = highlightCode(code, 'ts');
    expect(expected.flat().map((token) => token.kind)).toContain('keyword');
    for (const tag of ['TS', 'Ts', ' ts ', '\tTypeScript\n', '.ts', 'ts {1,3}', 'ts title="a.ts"', 'ts,linenos']) {
      expect(highlightCode(code, tag)).toEqual(expected);
      expect(languageLabel(tag)).toBe('TypeScript');
    }
    expect(languageLabel('C++')).toBe('C++');
    expect(languageLabel('Objective-C')).toBe('Objective-C');
    expect(languageLabel('SHELL-SESSION')).toBe('Console');
  });

  test.each([
    ['c', 'C'],
    ['h', 'C'],
    ['cpp', 'C++'],
    ['c++', 'C++'],
    ['hpp', 'C++'],
    ['cuda', 'CUDA C++'],
    ['cu', 'CUDA C++'],
    ['csharp', 'C#'],
    ['cs', 'C#'],
    ['c#', 'C#'],
    ['java', 'Java'],
    ['kt', 'Kotlin'],
    ['swift', 'Swift'],
    ['golang', 'Go'],
    ['rs', 'Rust'],
    ['js', 'JavaScript'],
    ['mjs', 'JavaScript'],
    ['node', 'JavaScript'],
    ['jsx', 'JSX'],
    ['ts', 'TypeScript'],
    ['tsx', 'TSX'],
    ['php', 'PHP'],
    ['scala', 'Scala'],
    ['dart', 'Dart'],
    ['zig', 'Zig'],
    ['glsl', 'GLSL'],
    ['shader', 'GLSL'],
    ['hlsl', 'HLSL'],
    ['wgsl', 'WGSL'],
    ['objective-c', 'Objective-C'],
    ['objc', 'Objective-C'],
    ['m', 'Objective-C'],
    ['py', 'Python'],
    ['rb', 'Ruby'],
    ['lua', 'Lua'],
    ['r', 'R'],
    ['pl', 'Perl'],
    ['shell', 'Shell'],
    ['sh', 'Shell'],
    ['bash', 'Bash'],
    ['zsh', 'Zsh'],
    ['console', 'Console'],
    ['ps1', 'PowerShell'],
    ['sql', 'SQL'],
    ['mysql', 'MySQL'],
    ['postgres', 'PostgreSQL'],
    ['postgresql', 'PostgreSQL'],
    ['sqlite', 'SQLite'],
    ['plsql', 'PL/SQL'],
    ['matlab', 'MATLAB'],
    ['octave', 'Octave'],
    ['jl', 'Julia'],
    ['json', 'JSON'],
    ['jsonc', 'JSONC'],
    ['json5', 'JSON5'],
    ['yml', 'YAML'],
    ['toml', 'TOML'],
    ['ini', 'INI'],
    ['conf', 'Config'],
    ['properties', 'Properties'],
    ['env', 'Dotenv'],
    ['xml', 'XML'],
    ['html', 'HTML'],
    ['htm', 'HTML'],
    ['svg', 'SVG'],
    ['xhtml', 'XHTML'],
    ['vue', 'Vue'],
    ['css', 'CSS'],
    ['scss', 'SCSS'],
    ['sass', 'Sass'],
    ['less', 'Less'],
    ['md', 'Markdown'],
    ['diff', 'Diff'],
    ['patch', 'Patch'],
    ['docker', 'Dockerfile'],
    ['make', 'Makefile'],
    ['cmake', 'CMake'],
    ['latex', 'LaTeX'],
    ['tex', 'TeX'],
    ['proto', 'Protobuf'],
    ['gql', 'GraphQL'],
    ['text', 'Plain text'],
    ['txt', 'Plain text'],
    ['plain', 'Plain text'],
  ])('%s is shown as %s', (tag, label) => {
    expect(languageLabel(tag)).toBe(label);
  });

  test('a tag that is empty or not known has no label', () => {
    for (const tag of ['', '  ', 'klingon', 'c+', 'javascripts', '{ts}', 'constructor', 'toString', '__proto__']) {
      expect(languageLabel(tag)).toBeNull();
    }
  });
});

// -------------------------------------------------------------- hostile input

describe('code written to take long', () => {
  const LENGTH = 200_000;
  /** Quotes, slashes and brackets: each opens something in one language or another. */
  const UNITS = ['"', "'", TICK, '/', '[', '(', '{', '<'];

  test.each(CANONICAL)('a long line of one character is read by %s in well under a second', (tag) => {
    for (const unit of UNITS) {
      const code = unit.repeat(Math.ceil(LENGTH / unit.length));
      const started = performance.now();
      const lines = highlightCode(code, tag);
      const took = performance.now() - started;
      expect(took, `${JSON.stringify(unit)} repeated`).toBeLessThan(500);
      expect(lines).toHaveLength(code.split('\n').length);
    }
  });

  test('a long line of ordinary code takes no longer', () => {
    const statement = 'const value = compute(items[0], "text", 0x1F) /* note */ + other.field; ';
    const code = statement.repeat(Math.ceil(LENGTH / statement.length));
    for (const tag of ['ts', 'c', 'python', 'sh', 'css', 'yaml', 'markdown']) {
      const started = performance.now();
      const lines = highlightCode(code, tag);
      expect(performance.now() - started).toBeLessThan(500);
      expect(textOf(lines[0])).toBe(code);
    }
  });

  test('marks that only almost close what was opened do not make it slow', () => {
    let fences = '';
    for (let count = 1; fences.length < LENGTH; count++) fences += `${TICK.repeat(count)} `;
    const cases: [string, string][] = [
      ['markdown', fences],
      ['rust', `r${'#'.repeat(255)}"${`"${'#'.repeat(254)}`.repeat(780)}`],
      ['lua', `[${'='.repeat(64)}[${`]${'='.repeat(63)}`.repeat(3000)}`],
      ['cpp', `R"abcdefghijklmnop(${')abcdefghijklmno'.repeat(12_000)}`],
      ['js', 'x = /a[\n'.repeat(25_000)],
      ['js', '/a['.repeat(66_000)],
      ['ts', `${TICK}\${`.repeat(66_000)],
      ['rust', '#[\n'.repeat(66_000)],
      ['rust', "'\\".repeat(100_000)],
      ['python', '\\'.repeat(LENGTH)],
      ['css', 'a:b //,\n'.repeat(25_000)],
      ['scss', 'a:b,\n'.repeat(40_000)],
      ['css', 'a:#{'.repeat(50_000)],
      ['scss', 'a: #{'.repeat(40_000)],
      ['less', 'a:# {'.repeat(40_000)],
      ['sass', 'a:b#{'.repeat(40_000)],
      ['less', 'a:@{b\n'.repeat(33_000)],
      ['css', 'a:b\n\n'.repeat(40_000)],
      ['html', `<style>${'a:#{'.repeat(50_000)}`],
      ['html', '<script>'.repeat(25_000)],
      ['sh', 'cat <<A\n'.repeat(25_000)],
      ['sh', '${'.repeat(100_000)],
      ['sh', '$(('.repeat(66_000)],
      ['sh', '2>&1 '.repeat(40_000)],
      ['makefile', 'a:=$('.repeat(40_000)],
      ['yaml', '- a: |\n'.repeat(28_000)],
      ['yaml', 'a: [*b, '.repeat(25_000)],
      ['perl', '=a\n'.repeat(66_000)],
      ['perl', 's{'.repeat(100_000)],
      ['perl', 'q(\n'.repeat(66_000)],
      ['perl', 'print <<A;\n'.repeat(18_000)],
      ['ruby', 'x = <<~AB\n'.repeat(20_000)],
      ['ruby', '%w['.repeat(66_000)],
      ['php', '// a\n'.repeat(40_000)],
      ['php', '?>\n'.repeat(66_000)],
      ['php', '<?php ?> '.repeat(22_000)],
      ['php', `<?php ${'<<<A '.repeat(40_000)}`],
      ['php', `<?php ${'<<<A '.repeat(1000)}\n${'B\n'.repeat(90_000)}`],
      ['php', '$a-> '.repeat(40_000)],
      ['latex', '$ a\n\n'.repeat(40_000)],
      ['latex', `$$${' $ a'.repeat(50_000)}`],
      ['latex', '$\\begin{a}'.repeat(20_000)],
      ['c', '1.'.repeat(100_000)],
    ];
    for (const [tag, code] of cases) {
      const started = performance.now();
      const lines = highlightCode(code, tag);
      expect(performance.now() - started, tag).toBeLessThan(500);
      expect(lines.map(textOf).join('\n')).toBe(code);
    }
  });
});
