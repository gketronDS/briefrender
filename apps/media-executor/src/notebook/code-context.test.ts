import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartLabels, withoutLongValues } from './code-context.ts';

test('the labels the code gives its chart are found', () => {
  const code = 'plt.title("Revenue by month")\nax.set_ylabel(\'EUR, thousands\')\nax.set_xlabel(name)\nplt.suptitle(f"{x}")\nfig.supxlabel("Month")';
  assert.deepEqual(chartLabels(code), ['Revenue by month', 'EUR, thousands', 'Month']);
});

test('a label in a comment, an empty one or a repeated one is not taken', () => {
  assert.deepEqual(chartLabels('# plt.title("Old")\nplt.title("")\nplt.title("A")\nplt.title("A")'), ['A']);
});

test('long values, which may be keys, are not kept', () => {
  assert.equal(withoutLongValues('key = "test-key-not-real-0123456789"\nname = "Sales in May by region and team"'), 'key = "(long value left out)"\nname = "Sales in May by region and team"');
});

test('keys are taken out wherever they stand: after a word, in a label, in a setting', () => {
  const secrets = ['x = "Bearer abcdefghijklmnopqrstuvwx"', 'plt.title("test-key-abcdefghijklmnopqrst")', '%env NAME=hunter2', 'password = "hunter2"', '{"api_key": "hunter2"}', '!curl -H abcdefghij0123456789xyz'];
  for (const secret of secrets) {
    assert.doesNotMatch(withoutLongValues(secret), /hunter2|abcdefghij/, secret);
  }
  assert.equal(withoutLongValues('df.sort_values(by="web", key=len)'), 'df.sort_values(by="web", key=len)');
  assert.deepEqual(chartLabels(withoutLongValues('plt.title("test-key-abcdefghijklmnopqrst")')), []);
});

test('only a few labels of a bounded length are kept', () => {
  const labels = chartLabels(Array.from({ length: 5_000 }, (_, index) => `plt.title("${index} ${'word '.repeat(100)}")`).join('\n'));
  assert.equal(labels.length, 6);
  assert.ok(labels.every((label) => label.length <= 200));
});

test('hostile code is cleaned quickly', () => {
  const start = performance.now();
  for (const text of ['key'.repeat(100_000), '"'.repeat(300_000), 'a1'.repeat(150_000), '%env '.repeat(60_000), 'key=" '.repeat(60_000)]) {
    chartLabels(withoutLongValues(text));
  }
  assert.ok(performance.now() - start < 2_000);
});

test('a secret is found however its value is written', () => {
  for (const code of ['os.environ["OPENAI_API_KEY"] = "hunter2pass"', 'password = f"hunter2"', 'password = """hunter2"""', 'db_password: str = "hunter2"']) {
    assert.doesNotMatch(withoutLongValues(code), /hunter2/, code);
  }
});

test('a text that the chart does not show as written is no label', () => {
  assert.deepEqual(chartLabels('plt.title("Accuracy: {}".format(a))\nplt.title("Loss %.2f" % loss)\nx()  # plt.title("old")\nplt.title("Run #1", size=3)'), ['Run #1']);
});

test('a secret is found behind a longer type, a bracket and a call', () => {
  for (const code of ['db_password: str | None = "hunter2"', 'password = ("hunter2")', 'os.environ.setdefault("API_KEY", "hunter2")', "os.putenv('API_KEY', 'hunter2')"]) {
    assert.doesNotMatch(withoutLongValues(code), /hunter2/, code);
  }
  assert.equal(withoutLongValues('columns = ["key", "value"]'), 'columns = ["key", "value"]');
});
