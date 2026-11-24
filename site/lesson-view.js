import { element } from './dom.js';

const number = new Intl.NumberFormat('ja-JP');
const amount = value => number.format(BigInt(value));
const activityNames = { operating: '営業', investing: '投資', financing: '財務', transfer: '振替' };

function table(title, columns, rows, { numeric = [], subtotalFrom = rows.length } = {}) {
  const caption = element('caption', title);
  const labels = element('tr');
  for (const [index, label] of columns.entries()) {
    const header = element('th', label, numeric.includes(index) ? 'amount' : undefined);
    header.scope = 'col';
    labels.append(header);
  }
  const head = element('thead');
  head.append(labels);
  const body = element('tbody');
  for (const [rowIndex, values] of rows.entries()) {
    const row = element('tr', undefined, rowIndex >= subtotalFrom ? 'subtotal' : undefined);
    for (const [index, value] of values.entries()) {
      const cell = element(index === 0 ? 'th' : 'td', value, numeric.includes(index) ? 'amount' : undefined);
      if (index === 0) cell.scope = 'row';
      row.append(cell);
    }
    body.append(row);
  }
  const result = element('table');
  result.append(caption, head, body);
  const scroller = element('div', undefined, 'table-wrap');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', title);
  scroller.append(result);
  return scroller;
}

function compareTable(title, rows, subtotalFrom) {
  return table(title, ['項目', 'Coreの結果（円）', '期待値（円）'],
    rows.map(([name, actual, expected]) => [name, amount(actual), amount(expected)]),
    { numeric: [1, 2], subtotalFrom });
}

function sectionTable(title, subtotalLabel, actual, expected, name) {
  const expectedAmounts = new Map(expected.lines.map(line => [line.account, line.amount]));
  const rows = actual.lines.map(line => [name(line.account), line.amount, expectedAmounts.get(line.account)]);
  rows.push([subtotalLabel, actual.total, expected.total]);
  return compareTable(title, rows, actual.lines.length);
}

function journalView({ lesson }, name) {
  const panels = (lesson.sourceTables ?? []).map(source => table(source.title, source.headers, source.rows));
  const opening = lesson.opening.map(item => [name(item.account),
    item.side === 'debit' ? amount(item.amount) : '—', item.side === 'credit' ? amount(item.amount) : '—']);
  if (opening.length) panels.push(table('期首残高', ['科目', '借方（円）', '貸方（円）'], opening, { numeric: [1, 2] }));
  const postings = lesson.entries.flatMap(entry => entry.lines.map((line, index) => [
    index === 0 ? entry.memo : '〃', name(line.account),
    line.side === 'debit' ? amount(line.amount) : '—', line.side === 'credit' ? amount(line.amount) : '—',
    activityNames[line.activity] ?? '—',
  ]));
  if (postings.length) {
    panels.push(table('例題の仕訳', ['取引・摘要', '科目', '借方（円）', '貸方（円）', 'CS区分'], postings, { numeric: [2, 3] }));
  } else {
    panels.push(element('p', 'この演習では確認問題の前提を使って答えを求めます。', 'panel-note'));
  }
  return panels;
}

function profitAndLossView({ lesson, actual, expected }, name) {
  const pl = actual.profitAndLoss;
  const reference = expected.profitAndLoss;
  return [
    element('p', lesson.guide?.profitAndLoss, 'panel-note'),
    sectionTable('収益', '収益合計', pl.revenue, reference.revenue, name),
    sectionTable('費用', '費用合計', pl.expenses, reference.expenses, name),
    compareTable('当期の損益', [['当期純損益', pl.netIncome, reference.netIncome]], 0),
  ];
}

function balanceSheetView({ lesson, actual, expected }, name) {
  const bs = actual.balanceSheet;
  const reference = expected.balanceSheet;
  return [
    element('p', lesson.guide?.balanceSheet, 'panel-note'),
    sectionTable('資産', '資産合計', bs.assets, reference.assets, name),
    sectionTable('負債', '負債合計', bs.liabilities, reference.liabilities, name),
    sectionTable('純資産の計上科目', '計上科目の合計', bs.equity, reference.equity, name),
    compareTable('純資産と現金の内訳', [
      ['期首の未締切損益', bs.openingUnclosedIncome, reference.openingUnclosedIncome],
      ['当期純損益（PL）', bs.periodNetIncome, reference.periodNetIncome],
      ['純資産合計', bs.totalEquity, reference.totalEquity],
      ['現金及び現金同等物（CSの期末現金）', bs.cashAndEquivalents, reference.cashAndEquivalents],
    ], 2),
  ];
}

function cashFlowView({ lesson, actual, expected }) {
  const labels = [
    ['openingCash', '期首現金'], ['operating', '営業活動'], ['investing', '投資活動'],
    ['financing', '財務活動'], ['netChange', '現金の純増減'], ['closingCash', '期末現金（BSに連動）'],
  ];
  return [
    element('p', lesson.guide?.cashFlow, 'panel-note'),
    compareTable('現金の増減', labels.map(([key, label]) =>
      [label, actual.cashFlow[key], expected.cashFlow[key]]), 4),
  ];
}

function ledgerView({ actual }, name) {
  const rows = actual.ledger.rows.map(row =>
    [name(row.account), amount(row.opening), amount(row.debit), amount(row.credit), amount(row.closing)]);
  return [
    element('p', 'Coreが返した全科目の期首・借方・貸方・期末を、テスト側の整数計算と照合済みです。期首・期末の貸方残高は負数で表示します。', 'panel-note'),
    table('科目別の試算表', ['科目', '期首（円）', '借方（円）', '貸方（円）', '期末（円）'], rows, { numeric: [1, 2, 3, 4] }),
  ];
}

function questionsView({ lesson, answers }) {
  const questions = lesson.questions ?? [];
  if (!questions.length) {
    return [element('p', 'この演習では、仕訳から試算表と3表を照合しています。', 'panel-note')];
  }
  const list = element('ol', undefined, 'questions');
  for (const question of questions) {
    const value = answers[question.id];
    const display = /^-?\d+$/.test(value) ? amount(value) : value;
    const answer = [display, question.unit].filter(Boolean).join(' ');
    const item = element('li');
    item.append(element('p', question.prompt), element('p', `期待値 ${answer}`, 'answer'));
    list.append(item);
  }
  return [
    element('p', 'テスト側の期待値を入力し、教材が正解と判定したことをPlaywrightで確認しました。', 'panel-note'),
    list,
  ];
}

const views = {
  journal: journalView, pl: profitAndLossView, bs: balanceSheetView,
  cs: cashFlowView, ledger: ledgerView, questions: questionsView,
};

export function renderLessonPanel(panel, view, evidence) {
  const accounts = new Map(evidence.lesson.accounts.map(account => [account.id, account.name]));
  panel.replaceChildren(...views[view](evidence, id => accounts.get(id) ?? id));
}

export function renderKeyValues(container, { actual, expected }) {
  const rows = [
    ['PL　当期純損益', actual.profitAndLoss.netIncome, expected.profitAndLoss.netIncome],
    ['BS　資産合計', actual.balanceSheet.assets.total, expected.balanceSheet.assets.total],
    ['CS　期末現金', actual.cashFlow.closingCash, expected.cashFlow.closingCash],
  ];
  container.replaceChildren(...rows.map(([label, value, reference]) => {
    const item = element('div');
    const figure = element('dd', amount(value));
    figure.append(element('small', ' 円'));
    item.append(element('dt', label), figure, element('dd', `期待値 ${amount(reference)} 円`, 'expected'));
    return item;
  }));
}
