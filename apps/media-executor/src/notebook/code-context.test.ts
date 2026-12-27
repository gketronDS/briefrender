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
