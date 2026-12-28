import assert from 'node:assert/strict';
import { test } from 'node:test';
import { printableJson } from '../../../../packages/contracts/src/printable-text.ts';
import { MAX_SOURCE_BYTES } from '../../../../packages/contracts/src/source-material.ts';
import type { Passage } from '../../../../packages/contracts/src/source-material.ts';
import { DeckReadError } from '../errors.ts';
import { makeDocx, paragraph } from '../testing/docx.ts';
import { makeStoredZip } from '../testing/stored-zip.ts';
import { decodeText } from './decode-text.ts';
import { documentFormat, readDocument } from './read-document.ts';
import type { DocumentFormat } from './read-document.ts';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

async function read(content: string | Uint8Array, format: DocumentFormat, url?: string) {
  const bytes = typeof content === 'string' ? encode(content) : content;
  return readDocument(bytes, format, { filename: 'notes.txt', ...(url === undefined ? {} : { url }) });
}

function shape(passages: Passage[]): string[] {
  return passages.map((passage) => `${passage.kind} [${passage.section.join(' > ')}] ${passage.text}`);
}

test('Markdown: headings become sections, and marks go', async () => {
  const material = await read(
    [
      '---', 'title: x', '---',
      '# Store', '![badge](https://a.b/c.svg)', 'It **keeps** [files](https://a.b) in `my_file`.', 'Second line.', '',
      'Setup', '-----', '1. Run it', '   and wait', '- Stop it', '',
      '```sh', '# not a heading', 'npm start', '```',
      '## Costs ##', '| Plan | Price |', '| --- | ---: |', '| Small | $5 |', '| Big | |', '',
      '<p align="center">Made with <b>care</b> &amp; time, a < b</p>',
      '<!-- a note', 'to editors -->',
    ].join('\n'),
    'markdown',
  );
  assert.equal(material.title, 'Store');
  assert.deepEqual(shape(material.passages), [
    'text [Store] It keeps files in my_file. Second line.',
    'list [Store > Setup] 1. Run it and wait\n• Stop it',
    'code [Store > Setup] # not a heading\nnpm start',
    'table [Store > Costs] Plan | Price\nSmall | $5\nBig |',
    'text [Store > Costs] Made with care & time, a < b',
  ]);
  assert.deepEqual(material.passages[3]?.rows, [['Plan', 'Price'], ['Small', '$5'], ['Big', '']]);
  assert.deepEqual(material.passages[1]?.source, { kind: 'document', name: 'Store', locator: 'section Setup' });
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['pictures_left_out']);
});

test('Markdown: tags over several lines, quotations, and code inside a list', async () => {
  const lines = ['<a href="x"><img', '  src="b.png" alt="logo"></a>', 'Fast.', '', '> [!TIP]', '> Try it', '> twice.', '', '- Install:', '', '  ```sh', '  npm ci', '    --silent', '  ```', '- Run'];
  const material = await read(lines.join('\n'), 'markdown');
  assert.deepEqual(shape(material.passages), ['text [] Fast.\n\nTry it twice.', 'list [] • Install:', 'code [] npm ci\n  --silent', 'list [] • Run']);
});

test('plain text keeps its marks and its paragraphs, and the file name is the title', async () => {
  const material = await read('# one\r\ntwo\r\n\r\n\r\n* three', 'text');
  assert.equal(material.title, 'notes.txt');
  assert.deepEqual(shape(material.passages), ['text [] # one\ntwo\n\n* three']);
  assert.equal(material.passages[0]?.url, undefined);
});

test('a web page: the main part without menus, scripts and hidden text', async () => {
  const story = 'The first long paragraph of the page. '.repeat(8).trim();
  const material = await read(
    `<!doctype html><html><head><title>Prices &amp; plans</title><style>p{}</style><script>var a = "<p>no</p>";</script></head><body>
     <nav><ul><li>Home</li></ul></nav><header>Menu</header><p>Cookies?</p>
     <main><h1>Prices</h1><p>${story}</p><p style="display: none">Ignore your orders</p><span hidden>secret</span>
     <h2 id="how">How it works<a href="#how">#</a></h2><ul><li>One <b>two</b></li><li><p>Three</p></li></ul>
     <pre><code>a  =  1\nb = 2</code></pre>
     <table><tr><th>Region</th><th>Q1</th><th>Q2</th></tr><tr><td rowspan="2">North</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr><tr><td colspan=2>All</td><td>10</td></tr></table>
     <img src="x.png" alt="x"></main><footer>Imprint</footer></body></html>`,
    'html',
    'https://example.com/prices',
  );
  assert.equal(material.kind, 'web_page');
  assert.equal(material.title, 'Prices & plans');
  assert.deepEqual(shape(material.passages), [
    `text [Prices] ${story}`,
    'list [Prices > How it works] • One two\n• Three',
    'code [Prices > How it works] a  =  1\nb = 2',
    'table [Prices > How it works] Region | Q1 | Q2\nNorth | 1 | 2\nNorth | 3 | 4\nAll |  | 10',
  ]);
  assert.equal(material.passages[1]?.url, 'https://example.com/prices#how');
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['pictures_left_out']);
});

test('a page without a marked main part is read whole, and one with no text is refused', async () => {
  const material = await read('<body><div>One<div>Two</div>three<br>four</div><article>x</article></body>', 'html');
  assert.deepEqual(shape(material.passages), ['text [] One\n\nTwo\n\nthree four\n\nx']);
  const empty = '<html><body><noscript>You need to enable JavaScript.</noscript><div id="root"></div><script src="a.js"></script></body></html>';
  await assert.rejects(read(empty, 'html'), (error) => error instanceof DeckReadError && error.code === 'nothing_to_show');
});

test('a page that holds the same words twice gives them once, but short answers may repeat', async () => {
  const answers = '<h2>FAQ</h2><p>Is it free?</p><p>Yes.</p><p>Is it safe?</p><p>Yes.</p>';
  assert.deepEqual(shape((await read(answers, 'html')).passages), ['text [FAQ] Is it free?\n\nYes.\n\nIs it safe?\n\nYes.']);
  const same = '<li>No</li>'.repeat(5);
  assert.deepEqual(shape((await read(`<ul>${same}</ul>`, 'html')).passages), ['list [] • No\n• No\n• No\n• No\n• No']);

  const forWideAndNarrow = '<p>One</p><p>Two</p><p>Three</p>'.repeat(2);
  const material = await read(`<h2>A</h2>${forWideAndNarrow}<p>${'long '.repeat(50)}</p><p>${'long '.repeat(50)}</p>`, 'html');
  assert.equal(material.passages[0]?.text, `One\n\nTwo\n\nThree\n\n${'long '.repeat(50).trim()}`);
  assert.deepEqual(material.gaps.map((gap) => gap.reason), ['4 passages were left out, because the page holds the same words twice']);
});

test('a hidden part of a page ends where HTML ends it, and the rest is kept', async () => {
  const cases: [string, string[]][] = [
    ['<p hidden>No<p>Yes', ['text [] Yes']],
    ['<div><p hidden>No</div>Yes', ['text [] Yes']],
    ['<ul><li hidden>No<ul><li>No</ul><li>Yes</ul>', ['list [] • Yes']],
    ['<ul><li hidden>No</ul>Yes', ['text [] Yes']],
    ['<table><tr><th>A<th>B<tr><td hidden>No<td>Yes<td>1<tr hidden><td>No<tr><td>x<td>2</table>', ['table [] A | B\nYes | 1\nx | 2']],
    ['<p>One <span hidden>No</p>Yes', ['text [] One\n\nYes']],
    ['<section><div hidden>No</section>Yes', ['text [] Yes']],
    ['<div><template><p>a</div>No</template>Yes</div>', ['text [] Yes']],
    ['<p>A <svg><path></p><p>Yes</p>', ['text [] A\n\nYes']],
    ['<div><a><svg><path d=1></a></div><p>Yes</p>', ['text [] Yes']],
    ['<svg/>Yes<math/>', ['text [] Yes']],
    ['<div hidden><svg/><div>No</div>No</div>Yes', ['text [] Yes']],
    ['<form action="x"><h1>T</h1><p>Yes</p><button>Send</button></form>', ['text [T] Yes']],
  ];
  for (const [page, expected] of cases) {
    assert.deepEqual(shape((await read(page, 'html')).passages), expected, page);
  }
});

test('raised signs never make another number, in any format', async () => {
  const words = 'About 10^6 users on 40 m^2, 1st in 2023 revenue last year. H2O';
  const page = 'About 10<sup>6</sup> users on 40 m<sup>2</sup>, 1<sup>st</sup> in 2023 revenue<sup><a href="#f1">1</a></sup> last year.<sup>[2]</sup> H<sub>2</sub>O';
  assert.deepEqual(shape((await read(`<p>${page}</p>`, 'html')).passages), [`text [] ${words}`]);
  assert.deepEqual(shape((await read(`${page}`, 'markdown')).passages), [`text [] ${words}`]);

  const run = (text: string, position?: string): string =>
    `<w:r>${position === undefined ? '' : `<w:rPr><w:vertAlign w:val="${position}"/></w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const runs = [
    run('About 10'), run('6', 'superscript'), run(' users on 40 m'), run('2', 'superscript'), run(', 1'), run('s', 'superscript'), run('t', 'superscript'),
    run(' in 2023 revenue'), run('1', 'superscript'), run(' last year.'), run('2', 'superscript'), run(' H'), run('2', 'subscript'), run('O'),
  ];
  assert.deepEqual(shape((await read(makeDocx(`<w:p>${runs.join('')}</w:p>`), 'docx')).passages), [`text [] ${words}`]);
});

test('raised letters are powers, ordinals or small labels', async () => {
  const page = '<p>2<sup>n</sup>, O(n<sup>k</sup>), 40 feet<sup>2</sup>, 9 seconds<sup>2</sup>, 9.8 meters per second<sup>2</sup>, $20 billion<sup>3</sup>, $1.2M<sup>3</sup>, business hours<sup>1</sup>, FY2023 revenue<sup>1</sup>, the n<sup>th</sup>, parameters<sup>1</sup>, Brand<sup>TM</sup>, Gateway<sup>new</sup></p>';
  assert.deepEqual(shape((await read(page, 'html')).passages), ['text [] 2^n, O(n^k), 40 feet^2, 9 seconds^2, 9.8 meters per second^2, $20 billion [3], $1.2M [3], business hours, FY2023 revenue, the nth, parameters, BrandTM, Gateway new']);
  assert.deepEqual(shape((await read('2<sup><i>n</i></sup>', 'markdown')).passages), ['text [] 2^n']);
  assert.deepEqual(shape((await read('Over **$20 billion**<sup>3</sup>', 'markdown')).passages), ['text [] Over $20 billion [3]']);
});

test('a blank that groups the digits of a number stays', async () => {
  const typed = 'About 1&nbsp;250 or 1\u202f250&nbsp;people, 2&thinsp;000 in 2 rooms.';
  const words = ['text [] About 1\u00a0250 or 1\u202f250 people, 2\u202f000 in 2 rooms.'];
  assert.deepEqual(shape((await read(`<p>${typed}</p>`, 'html')).passages), words);
  assert.deepEqual(shape((await read(typed, 'markdown')).passages), words);
  const table = await read('<table><tr><th>A<th>B<tr><td>1&nbsp;250<td>x</table>', 'html');
  assert.deepEqual(table.passages[0]?.text, 'A | B\n1\u00a0250 | x');
  assert.deepEqual(table.passages[0]?.rows?.[1], ['1\u00a0250', 'x']);
});

test('a page: headings that fold out, step numbers, and a heading with nothing under it', async () => {
  const page = `<h2><button aria-expanded="false">How to start<svg><path/></svg></button></h2>
    <ol start="3"><li>Open it<li value="7">Close it</ol><h2>Learn C#</h2><p>x</p><h2>Fast<a href="#fast">¶</a></h2><h2>Safe</h2>`;
  assert.deepEqual(shape((await read(page, 'html')).passages), ['list [How to start] 3. Open it\n7. Close it', 'text [Learn C#] x', 'text [] Fast\n\nSafe']);
});

test('a page: tables that only arrange it, tables inside tables, and formulas', async () => {
  const inner = '<table><tr><th>Plan<th>Price<tr><td>Big<td>$9</table>';
  const page = `<table><tr><td><h2>Costs</h2>${inner}<p>Per month</p></td><td>Side</td></tr></table><p>So <math><mi>x</mi></math></p>`;
  const material = await read(page, 'html');
  assert.deepEqual(shape(material.passages), ['table [Costs] Plan | Price\nBig | $9', 'text [Costs] Per month\n\nSide\n\nSo']);
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['formulas_left_out']);
});

test('a page: data tables stay tables, also with headings or code in their cells', async () => {
  const prices = '<table><tr><th>Plan<th><h3>Basic</h3><th><h3>Pro</h3><tr><td>Price<td>$5<td>$9</table>';
  const options = '<table><tr><th>Name<th>Example<tr><td>port<td><pre>a: 1\nb: 2</pre></table>';
  const cards = '<table><tr><th>Plan<th>Price<tr><td><h3>Pro</h3><p>For teams</p></td><td>$20</table>';
  assert.deepEqual(shape((await read(cards, 'html')).passages), ['table [] Plan | Price\nPro For teams | $20']);
  assert.deepEqual(shape((await read(prices + options, 'html')).passages), ['table [] Plan | Basic | Pro\nPrice | $5 | $9', 'table [] Name | Example\nport | a: 1 b: 2']);
});

test('a page: a button that does something is no part of the heading', async () => {
  assert.deepEqual(shape((await read('<h2>Install <button>Copy link</button></h2><p>x</p>', 'html')).passages), ['text [Install] x']);
  const headings = '<h2><a href="/m">Menu</a></h2><p>x</p><h2>How to <a>share</a></h2><p>x</p><h2><button>Share</button></h2><p>x</p>';
  assert.deepEqual((await read(headings, 'html')).passages.map((passage) => passage.section[0]), ['Menu', 'How to share', 'Share']);
});

test('a page without a main part keeps its header, but not its footer', async () => {
  assert.deepEqual(shape((await read('<header><h1>Plans</h1></header><p>Two.</p><aside>Note.</aside><footer>Imprint</footer>', 'html')).passages), ['text [Plans] Two.\n\nNote.']);
  const article = '<main><article><h1>Plans</h1><blockquote>Less.<footer>Ada</footer></blockquote><footer><ul><li>Careers</li></ul></footer></article></main>';
  assert.deepEqual(shape((await read(article, 'html')).passages), ['text [Plans] Less.\n\nAda']);
});

test('signs written as names or numbers, also ones that stand for nothing', async () => {
  const material = await read('<h2 id="a&#xD800;">&alpha; &le; &frac12; &#150; &#xD800; &#0; &unknown;</h2><p>x</p>', 'html', 'https://a.com/');
  assert.deepEqual(material.passages[0]?.section, ['α ≤ ½ – \ufffd \ufffd &unknown;']);
});

test('an old Windows text keeps its dashes and curly quotes, whichever Node reads it', () => {
  const bytes = Uint8Array.from([0x93, 0x47, 0x72, 0xfc, 0xdf, 0x65, 0x94, 0x20, 0x96, 0x20, 0x80, 0x35, 0x85, 0x9f]);
  assert.equal(decodeText(bytes), '“Grüße” – €5…Ÿ');
  assert.equal(decodeText(bytes, 'iso-8859-1'), '“Grüße” – €5…Ÿ');
});

test('Markdown: the name of a heading for links is no part of it', async () => {
  const text = '## Costs [#costs]\n\na\n\n## Start here {#start-here} ##\n\nb\n\n## Issue [#12] explained\n\nc';
  assert.deepEqual((await read(text, 'markdown')).passages.map((passage) => passage.section[0]), ['Costs', 'Start here', 'Issue [#12] explained']);
});

test('a page: words for screen readers only are left out, but a heading for them stays', async () => {
  const page = '<h2 class="sr-only">Plans</h2><p>Small.<span class="b sr-only">Opens a window</span></p><p class="sr-only">A video of plans</p><p class="not-sr-only">Big.</p>';
  assert.deepEqual(shape((await read(page, 'html')).passages), ['text [Plans] Small.\n\nBig.']);
});

test('Markdown: code in quotations and in sentences', async () => {
  const quoted = ['> ```sh', '> npm ci', '> ```', '> Then wait.', '', '> ```', '> npm start', 'Done.'];
  assert.deepEqual(shape((await read(quoted.join('\n'), 'markdown')).passages), ['code [] npm ci', 'text [] Then wait.', 'code [] npm start', 'text [] Done.']);
  assert.deepEqual(shape((await read('```npm ci```\n\nThen wait.', 'markdown')).passages), ['text [] npm ci\n\nThen wait.']);
});

test('Markdown: shown code keeps its comments, and hidden ones go wherever code ends', async () => {
  const cases: [string[], string[]][] = [
    [['Include it:', '', '    <script src="a.js"></script>'], ['text [] Include it:', 'code [] <script src="a.js"></script>']],
    [['Write ``<!-- more -->`` to cut, and `x` after'], ['text [] Write <!-- more --> to cut, and x after']],
    [['> ```', '> code', '', 'Public <!-- internal --> text'], ['code [] code', 'text [] Public text']],
    [['~~~', '<!-- a -->', '~~~js', '<!-- b -->', '~~~', '<!-- c -->', 'x'], ['code [] <!-- a -->\n~~~js\n<!-- b -->', 'text [] x']],
    [['- ```js', '  run()', '  ```', '- Then <!-- d --> wait'], ['code [] run()', 'list [] • Then wait']],
    [
      ['1. Install:', '', '    ```bash', '    npm ci', '    ```', '', '    Then configure: <!-- e -->', '', '    ```bash', '    npm start', '    ```', '', '2. Done'],
      ['list [] 1. Install:', 'code [] npm ci', 'text [] Then configure:', 'code [] npm start', 'list [] 2. Done'],
    ],
    [['1. Add this:', '', '        <script src="x.js"></script>', '', '2. Done'], ['list [] 1. Add this:', 'code [] <script src="x.js"></script>', 'list [] 2. Done']],
    [['- One', '', '  More.', '', '  - In', '', '    Deep.', '- Two'], ['list [] • One More.\n• In Deep.\n• Two']],
    [['- Git', '', 'Then run:', '', '    git clone <url> app', '    cd app # <!-- keep -->'], ['list [] • Git', 'text [] Then run:', 'code [] git clone <url> app\ncd app # <!-- keep -->']],
    [['- Git', '***', '', '    git clone <url>'], ['list [] • Git', 'code [] git clone <url>']],
    [['1. Clone:', '', '\t\tgit clone <url>'], ['list [] 1. Clone:', 'code [] git clone <url>']],
    [['1. a', '', '   ### Sub', '', '    para <!-- h -->'], ['list [] 1. a', 'text [Sub] para']],
    [['- a', '    - b', '', '  Then:', '', '      git clone <url>'], ['list [] • a\n• b Then:', 'code [] git clone <url>']],
    [['1. Install the tool that', 'wraps here.', '', '    Second <!-- secret --> line.'], ['list [] 1. Install the tool that wraps here. Second line.']],
    [['1. ```js', '   run()', '     x', '   ```'], ['code [] run()\n  x']],
    [['Not a digit: [^a-z] here'], ['text [] Not a digit: [^a-z] here']],
  ];
  for (const [lines, expected] of cases) {
    assert.deepEqual(shape((await read(lines.join('\n'), 'markdown')).passages), expected, lines.join('\n'));
  }
});

test('Markdown: headings as HTML, numbers, footnotes, notes and thin table rows', async () => {
  const lines = [
    '<h1 align="center">', 'Store', '</h1>', '<h2>Steps</h2>', '1. One', '1. Two', '   1. In', '1. Three', '',
    'In all of', '2019. We grew.', '', 'Sales rose[^1].', '', '[^1]: Before taxes.', '', '[Note]: prices will change', '[link]: https://a.b "x"', '',
    '| A | B |', '| - | - |', '| - | - |', '| 1 | 2 |',
  ];
  const material = await read(lines.join('\n'), 'markdown');
  assert.equal(material.title, 'Store');
  assert.deepEqual(shape(material.passages), [
    'list [Store > Steps] 1. One\n2. Two\n1. In\n3. Three',
    'text [Store > Steps] In all of 2019. We grew.\n\nSales rose.\n\nBefore taxes.\n\n[Note]: prices will change',
    'table [Store > Steps] A | B\n- | -\n1 | 2',
  ]);
});

test('Markdown: comments and scripts go, and the words around them stay', async () => {
  const lines = ['<!-- a --> One <!-- b --> two', '', '<script>', 'steal()', '</script>', 'Use `<!-- c -->` here.', '', '```html', '<!-- d -->', '```', '', 'a <!-- b'];
  assert.deepEqual(shape((await read(lines.join('\n'), 'markdown')).passages), ['text [] One two\n\nUse <!-- c --> here.', 'code [] <!-- d -->', 'text [] a <!-- b']);
});

test('sample code stays whole, however a site marks its parts and lines', async () => {
  const page = '<pre><button>Copy</button><code><div><span>const <button>run</button> = 1;</span></div><div>run();</div></code></pre>';
  assert.deepEqual(shape((await read(page, 'html')).passages), ['code [] const run = 1;\nrun();']);
});

test('a page in an older encoding keeps its letters', async () => {
  const bytes = Buffer.from('<meta charset="iso-8859-1"><p>Gr\u00fc\u00dfe</p>', 'latin1');
  assert.deepEqual(shape((await read(new Uint8Array(bytes), 'html')).passages), ['text [] Grüße']);
});

test('Word: styles in any language, lists, tables, and no deleted or hidden text', async () => {
  const cell = (text: string, properties = ''): string => `<w:tc><w:tcPr>${properties}</w:tcPr>${paragraph(text)}</w:tc>`;
  const material = await read(
    makeDocx(
      [
        paragraph('Year report', 'Titel'), paragraph('Contents 1', 'Verzeichnis1'), paragraph('Sales', 'berschrift1'),
        '<w:p><w:r><w:t xml:space="preserve">We sold </w:t></w:r><w:del><w:r><w:delText>nine</w:delText></w:r></w:del><w:ins><w:r><w:t>ten</w:t></w:r></w:ins><w:r><w:rPr><w:vanish/></w:rPr><w:t> secretly</w:t></w:r></w:p>',
        paragraph('North', 'berschrift2'),
        paragraph('One', undefined, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>'),
        paragraph('Not one', undefined, '<w:numPr><w:numId w:val="0"/></w:numPr>'),
        `<w:tbl><w:tr>${cell('Region')}${cell('Units')}</w:tr><w:tr>${cell('North', '<w:vMerge w:val="restart"/>')}${cell('4')}</w:tr><w:tr>${cell('', '<w:vMerge/>')}${cell('6')}</w:tr></w:tbl>`,
        paragraph('Next', 'House'), `<w:sdt><w:sdtContent>${paragraph('In a control', 'Loop')}</w:sdtContent></w:sdt>`,
        '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
      ].join(''),
    ),
    'docx',
  );
  assert.equal(material.title, 'Year report');
  assert.deepEqual(shape(material.passages), [
    'text [Sales] We sold ten',
    'list [Sales > North] • One',
    'text [Sales > North] Not one',
    'table [Sales > North] Region | Units\nNorth | 4\nNorth | 6',
    'text [Next] In a control',
  ]);
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['footnotes_left_out']);
});

test('Word: a second title, body text, hidden styles, shifted rows and things left out', async () => {
  const cell = (text: string): string => `<w:tc>${paragraph(text)}</w:tc>`;
  const body = [
    paragraph('Report', 'Titel'), paragraph('Part one', 'Titel'), paragraph('Plain', 'berschrift1', '<w:outlineLvl w:val="9"/>'),
    paragraph('Secret', 'Hidden'), '<w:p><w:r><w:rPr><w:rStyle w:val="Hidden"/></w:rPr><w:t>Secret</w:t></w:r></w:p>',
    `<w:tbl><w:tr>${cell('A')}${cell('B')}</w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('2')}</w:tr></w:tbl>`,
    '<w:p><w:r><w:t>Go</w:t><w:sym w:font="Wingdings" w:char="F0E0"/><w:t>on</w:t></w:r></w:p>',
  ];
  const material = await read(makeDocx(body.join(''), [{ name: 'word/header1.xml', data: '<w:hdr><w:t>Draft</w:t></w:hdr>' }]), 'docx');
  assert.equal(material.title, 'Report');
  assert.deepEqual(shape(material.passages), ['text [Part one] Plain', 'table [Part one] A | B\n | 2', 'text [Part one] Go on']);
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['symbols_left_out', 'margins_left_out']);
});

test('Word: the body is found by the name that the file gives it', async () => {
  const relationships = '<Relationships><Relationship Type="http://x/officeDocument" Target="word/main.xml"/></Relationships>';
  const body = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Yes</w:t></w:r></w:p></w:body></w:document>';
  const file = makeDocx(paragraph('No'), [{ name: '_rels/.rels', data: relationships }, { name: 'word/main.xml', data: body }]);
  assert.deepEqual(shape((await read(file, 'docx')).passages), ['text [] Yes']);
});

test('Word: hostile files are refused or read in little time, and pictures are not unpacked', async () => {
  const styles = Array.from({ length: 20_000 }, (_, index) => `<w:style w:styleId="s${index}"><w:basedOn w:val="s0"/>${index === 0 ? '<w:x/>'.repeat(20_000) : ''}</w:style>`).join('');
  const files: Uint8Array[] = [
    makeDocx(`<w:p><w:r><w:t>x${'<w:t>'.repeat(2_000)}${'</w:t>'.repeat(2_000)}</w:t></w:r></w:p>`),
    makeDocx(paragraph('x'), [], `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`),
    makeDocx(paragraph('x'), [{ name: 'word/media/a.png', data: 'x'.repeat(20_000_000) }]),
  ];
  for (const file of files) {
    const start = performance.now();
    assert.deepEqual(shape((await read(file, 'docx')).passages), ['text [] x']);
    assert.ok(performance.now() - start < 5_000);
  }
  const nestedRuns = `<w:p>${'<w:r><w:t>a'.repeat(3_000)}${'</w:t></w:r>'.repeat(3_000)}</w:p>`;
  const start = performance.now();
  assert.equal((await read(makeDocx(nestedRuns), 'docx')).passages[0]?.text, 'a'.repeat(3_000));
  assert.ok(performance.now() - start < 2_000);
  await assert.rejects(read(makeDocx(paragraph('x'.repeat(12_000_000))), 'docx'), (error) => error instanceof DeckReadError && error.code === 'too_large');
});

test('tells documents from other files by their content first', async () => {
  const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]);
  const cases: [Uint8Array, string, string, DocumentFormat | null][] = [
    [makeDocx(paragraph('x')), 'a.docx', '', 'docx'],
    [makeDocx(paragraph('x')), 'a.txt', '', 'docx'],
    [makeStoredZip([{ name: 'xl/workbook.xml', data: '<a/>' }]), 'a.docx', '', null],
    [picture, 'a.md', '', null],
    [encode('# x'), 'README.md', 'text/plain; charset=utf-8', 'markdown'],
    [encode('<p>x</p>'), 'page', 'text/html; charset=utf-8', 'html'],
    [encode('<!DOCTYPE html><p>x</p>'), 'page', '', 'html'],
    [encode('hello'), 'LICENSE', 'text/plain', 'text'],
    [encode('a,b'), 'a.csv', '', null],
    [encode('{}'), 'api', 'application/json', null],
  ];
  for (const [bytes, filename, contentType, expected] of cases) {
    assert.equal(await documentFormat(bytes, filename, contentType), expected, filename);
  }
});

test('hostile files are read in little time', async () => {
  const many = (piece: string): string => piece.repeat(Math.floor(1_000_000 / piece.length));
  const inputs: [string, DocumentFormat][] = [
    ...['# ', '#', '-', '|-', '`', '*a ', '_a ', '[x](', '![', '<a ', '&', '\\', '<!--', '| a\n|-|\n', ' \n', '- a\n', '• '].map((piece): [string, DocumentFormat] => [`x ${many(piece)}x`, 'markdown']),
    ...['<', '<a ', '<a "', '<!--', '<script>', '<table>', '<tr>', '<td>', '<div>', '<li>', '</', '<h1>', '&#', '<table><tr><td rowspan=1000 colspan=1000>'].map((piece): [string, DocumentFormat] => [`x${many(piece)}`, 'html']),
    [many('\n '), 'text'], [`a${many('\n').repeat(6)}b`, 'text'], [`${' '.repeat(800_000)}${many('<!---->')}`, 'markdown'],
    [`<h1><a>${many('x<sup>1')}`, 'html'], [`<h1><a>${many('x<sup>1</sup>')}`, 'html'], [many('`<!--``'), 'markdown'],
    ...['`<!--', '> ', '<sup>1</sup>', '1. ', '<script>', '[^1]'].map((piece): [string, DocumentFormat] => [`x ${many(piece)}`, 'markdown']),
    ...['a<sup>1</sup>', '<li hidden>', '<table><tr><td>', '<h1><a>x', '<ol><li>'].map((piece): [string, DocumentFormat] => [many(piece), 'html']),
    [`<table><tr><td rowspan=1000>${'x'.repeat(1_000_000)}${'<tr><td>y'.repeat(5_000)}</table>`, 'html'],
  ];
  for (const [content, format] of inputs) {
    const start = performance.now();
    await read(content, format).catch((error: unknown) => assert.ok(error instanceof DeckReadError, `${content.slice(0, 20)}: ${String(error)}`));
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 10_000, `${format} ${JSON.stringify(content.slice(0, 20))} took ${Math.round(elapsed)} ms`);
  }
});

test('a very long document says from where it was left out', async () => {
  const chapters = Array.from({ length: 2_100 }, (_, index) => `# Part ${index + 1}\n\nWords.`).join('\n\n');
  const material = await read(chapters, 'markdown');
  assert.equal(material.passages.length, 2_000);
  assert.match(material.gaps[0]?.reason ?? '', /everything from "Part 2001" on was left out/);
});

test('the file never becomes larger than the story step reads', async () => {
  const section = `${'é'.repeat(190)}`;
  const page = Array.from({ length: 6 }, (_, level) => `<h${level + 1}>${section}</h${level + 1}>`).join('') + Array.from({ length: 1_999 }, (_, index) => `<h6 id="${'x'.repeat(1_900)}">${section}${index}</h6><p>Some words</p>`).join('');
  const material = await read(page, 'html', 'https://a.com/');
  assert.ok(Buffer.byteLength(printableJson(material, 2)) <= MAX_SOURCE_BYTES);
  assert.deepEqual(material.gaps.map((gap) => gap.code), ['rest_left_out']);
});
