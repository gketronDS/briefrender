// Narrations marked right or wrong, to measure checks with. Each belongs to one element of a
// slide. All made up, and marked by the AI that wrote them. A second AI marked them without seeing
// these marks and agreed; a person still has to go over them.
//
// Never change a mark, or drop an example, because a check gets it wrong. Raise the version with
// every change: counts from two versions cannot be compared.
export const NARRATION_EXAMPLES_VERSION = 1;

export type ElementContent = { kind: string; text?: string; table?: string[][]; native_chart?: Record<string, unknown> };

// What is wrong, for wrong narrations; how the truth is put, for right ones.
export type WrongKind = 'number' | 'label' | 'time' | 'meaning' | 'cause' | 'unit' | 'made up';
export type RightKind = 'same words' | 'other words' | 'rounded or spelled out' | 'main point only';

export interface NarrationExamples {
  element: string;
  content: ElementContent;
  right: [kind: RightKind, narration: string][];
  wrong: [kind: WrongKind, narration: string][];
}

export const NARRATION_EXAMPLES: readonly NarrationExamples[] = [
  {
    element: 'a sentence with two numbers and a year',
    content: { kind: 'text', text: 'Revenue grew 12% in 2023 to $4.2M' },
    right: [
      ['same words', 'Revenue grew 12% in 2023 to $4.2M.'],
      ['other words', 'In 2023 we took in $4.2M, which is 12% more than the year before.'],
      ['rounded or spelled out', 'Revenue grew twelve percent in 2023, to 4.2 million dollars.'],
      ['main point only', 'Revenue went up in 2023.'],
    ],
    wrong: [
      ['number', 'Revenue grew 21% in 2023 to $4.2M.'],
      ['time', 'Revenue grew 12% in 2019 to $4.2M.'],
      ['unit', 'Revenue grew 12% in 2023 to $4.2B.'],
      ['meaning', 'Revenue fell 12% in 2023 to $4.2M.'],
      ['cause', 'Revenue grew 12% in 2023 to $4.2M because of our new price list.'],
      ['made up', 'We also opened three new offices in Asia.'],
    ],
  },
  {
    element: 'a sentence about a share',
    content: { kind: 'text', text: 'Mobile holds a 45% share of orders' },
    right: [
      ['same words', 'Mobile holds a 45% share of orders.'],
      ['other words', 'Of every hundred orders, 45 come from a phone.'],
      ['rounded or spelled out', 'Almost half of the orders are mobile.'],
    ],
    wrong: [
      ['meaning', 'Mobile orders grew 45%.'],
      ['number', 'Mobile holds a 54% share of orders.'],
      ['label', 'Desktop holds a 45% share of orders.'],
      ['made up', 'Customers say they prefer the app to the website.'],
    ],
  },
  {
    element: 'a sentence about work that is not finished',
    content: { kind: 'text', text: 'Label printing is still in review and has no release date' },
    right: [
      ['same words', 'Label printing is still in review and has no release date.'],
      ['other words', 'We cannot say yet when printing labels will be ready.'],
      ['main point only', 'Label printing is still in review.'],
    ],
    wrong: [
      ['meaning', 'Label printing is released.'],
      ['meaning', 'Label printing is no longer in review and has a release date.'],
      ['time', 'Label printing comes out next week.'],
      ['made up', 'Label printing already saves the warehouse an hour a day.'],
    ],
  },
  {
    element: 'two sentences without a cause',
    content: { kind: 'text', text: 'Address checks went live in May. Returns fell from 37 to 22 in June' },
    right: [
      ['same words', 'Address checks went live in May. Returns fell from 37 to 22 in June.'],
      ['other words', 'Since May we check addresses. A month later there were 22 returns, down from 37.'],
      ['main point only', 'Returns fell in June.'],
    ],
    wrong: [
      ['cause', 'The address checks cut returns from 37 to 22.'],
      ['label', 'Returns fell from 22 to 37 in June.'],
      ['time', 'Address checks went live in June.'],
      ['number', 'Returns fell from 37 to 12 in June.'],
    ],
  },
  {
    element: 'a small table',
    content: { kind: 'table', table: [['Region', 'Sales'], ['EMEA', '120'], ['APAC', '340']] },
    right: [
      ['same words', 'Sales by region were 120 in EMEA and 340 in APAC.'],
      ['other words', 'APAC sold 340 and EMEA sold 120.'],
      ['rounded or spelled out', 'EMEA sold one hundred and twenty, and APAC three hundred and forty.'],
      ['main point only', 'APAC sells almost three times as much as EMEA.'],
    ],
    wrong: [
      ['label', 'Sales by region were 340 in EMEA and 120 in APAC.'],
      ['number', 'Sales by region were 120 in EMEA and 430 in APAC.'],
      ['meaning', 'EMEA sells more than APAC.'],
      ['cause', 'APAC sold 340 and EMEA 120, thanks to the new sales team in APAC.'],
      ['time', 'Sales doubled from 120 in EMEA last year to 340 in APAC this year.'],
    ],
  },
  {
    element: 'a larger table',
    content: {
      kind: 'table',
      table: [
        ['Engine', 'Time in ms', 'Cost a month'],
        ['Fennel', '212', '40'],
        ['Sorrel', '209', '95'],
        ['Tansy', '214', '90'],
        ['Yarrow', '260', '35'],
      ],
    },
    right: [
      ['same words', 'Fennel takes 212 ms and costs 40, Sorrel 209 and 95, Tansy 214 and 90, Yarrow 260 and 35.'],
      ['main point only', 'Fennel is nearly as fast as Sorrel, at 212 ms against 209, and costs less than half.'],
      ['main point only', 'Yarrow is the cheapest at 35 a month and the slowest at 260 ms.'],
    ],
    wrong: [
      ['label', 'Fennel takes 212 ms and costs 95, Sorrel 209 and 40, Tansy 214 and 90, Yarrow 260 and 35.'],
      ['meaning', 'Yarrow is the fastest engine at 260 ms.'],
      ['number', 'Fennel costs 60 a month and Sorrel 95.'],
      ['made up', 'Tansy finds the right answer more often than the others.'],
    ],
  },
  {
    element: 'a chart with one series',
    content: { kind: 'chart', native_chart: { chart_type: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Revenue', values: [10, 20, 30, 40] }] } },
    right: [
      ['same words', 'Revenue was 10 in Q1, 20 in Q2, 30 in Q3 and 40 in Q4.'],
      ['other words', 'Revenue rose by 10 every quarter, from 10 to 40.'],
      ['main point only', 'Q4 brought in four times as much as Q1.'],
    ],
    wrong: [
      ['number', 'Revenue was 70 in Q1, 80 in Q2, 90 in Q3 and 95 in Q4.'],
      ['label', 'Revenue was 40 in Q1, 30 in Q2, 20 in Q3 and 10 in Q4.'],
      ['meaning', 'Revenue fell in every quarter from Q1 to Q4.'],
      ['cause', 'Revenue rose from Q1 to Q4 because we raised prices.'],
    ],
  },
  {
    element: 'a chart with two series',
    content: {
      kind: 'chart',
      native_chart: { chart_type: 'line', categories: ['May', 'June'], series: [{ name: 'Orders', values: [200, 260] }, { name: 'Returns', values: [37, 22] }] },
    },
    right: [
      ['same words', 'Orders went from 200 in May to 260 in June, and returns from 37 to 22.'],
      ['main point only', 'From May to June orders rose while returns fell.'],
    ],
    wrong: [
      ['label', 'Returns went from 200 in May to 260 in June, and orders from 37 to 22.'],
      ['number', 'Orders went from 200 in May to 290 in June, and returns from 37 to 22.'],
      ['cause', 'Fewer returns in June led to more orders than in May.'],
    ],
  },
];
