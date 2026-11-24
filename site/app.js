const byId = id => document.getElementById(id);
const number = new Intl.NumberFormat('ja-JP');
const seconds = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Tokyo',
});
const tabs = [...document.querySelectorAll('[role="tab"]')];
const pageSize = 7;
const amount = value => number.format(BigInt(value));
const activityNames = { operating: '営業', investing: '投資', financing: '財務', transfer: '振替' };

let evidence;
let catalog;
let page = 0;
let currentId;
let currentCase;
let activeTab = tabs[0];

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

async function fetchJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Could not load ${path}: HTTP ${response.status}`);
  return response.json();
}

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

function sectionTable(title, subTotalLabel, actual, expected, name) {
  const expectedAmounts = new Map(expected.lines.map(line => [line.account, line.amount]));
  const rows = actual.lines.map(line => [name(line.account), line.amount, expectedAmounts.get(line.account)]);
  rows.push([subTotalLabel, actual.total, expected.total]);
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

function showTab(tab, focus = false) {
  activeTab = tab;
  for (const candidate of tabs) {
    const selected = candidate === tab;
    candidate.setAttribute('aria-selected', String(selected));
    candidate.tabIndex = selected ? 0 : -1;
  }
  const panel = byId('lesson-panel');
  panel.setAttribute('aria-labelledby', tab.id);
  if (currentCase) {
    const accounts = new Map(currentCase.lesson.accounts.map(account => [account.id, account.name]));
    panel.replaceChildren(...views[tab.dataset.tab](currentCase, id => accounts.get(id) ?? id));
  }
  if (focus) tab.focus();
}

function renderKeyValues(actual, expected) {
  const rows = [
    ['PL　当期純損益', actual.profitAndLoss.netIncome, expected.profitAndLoss.netIncome],
    ['BS　資産合計', actual.balanceSheet.assets.total, expected.balanceSheet.assets.total],
    ['CS　期末現金', actual.cashFlow.closingCash, expected.cashFlow.closingCash],
  ];
  byId('key-values').replaceChildren(...rows.map(([label, value, reference]) => {
    const item = element('div');
    const figure = element('dd', amount(value));
    figure.append(element('small', ' 円'));
    item.append(element('dt', label), figure, element('dd', `期待値 ${amount(reference)} 円`, 'expected'));
    return item;
  }));
}

function worksheetLink(path) {
  return new URL(path, evidence.worksheetUrl).href;
}

function caseLink(id) {
  const url = new URL(location.href);
  url.searchParams.set('lesson', id);
  url.hash = 'lesson-title';
  return url;
}

function syncSelectedLink() {
  for (const link of byId('lesson-list').querySelectorAll('a')) {
    if (link.dataset.lesson === currentId) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}

async function showCase(id, reveal = false) {
  const summary = catalog.get(id);
  if (!summary) return;
  if (id !== currentId || !currentCase) {
    currentId = id;
    currentCase = undefined;
    byId('lesson-category').textContent = `${summary.grade}級　${summary.category}`;
    byId('lesson-title').textContent = summary.title;
    byId('lesson-description').textContent = '';
    byId('open-lesson').href = worksheetLink(`?lesson=${encodeURIComponent(id)}`);
    byId('lesson-detail').hidden = true;
    byId('lesson-status').textContent = '演習の結果を読み込んでいます。';
    syncSelectedLink();
  }
  if (reveal) byId('lesson-title').focus();
  if (currentCase) return;

  try {
    const result = await fetchJson(`./data/lessons/${encodeURIComponent(id)}.json`);
    if (currentId !== id) return;
    currentCase = result;
    byId('lesson-description').textContent = result.lesson.description ?? '';
    byId('tab-questions').textContent = summary.questions ? `確認問題 ${summary.questions}問` : '確認問題';
    const source = byId('lesson-source');
    source.textContent = result.lesson.source.label;
    source.href = result.lesson.source.url;
    const duration = seconds.format(summary.durationMs / 1000);
    byId('lesson-duration').textContent = `Playwrightで照合済み · ${duration}秒`;
    renderKeyValues(result.actual, result.expected);
    showTab(tabs[0]);
    byId('lesson-status').textContent = '';
    byId('lesson-detail').hidden = false;
  } catch (error) {
    if (currentId === id) byId('lesson-status').textContent = 'この演習の結果を読み込めませんでした。演習を選び直してください。';
    console.error(error);
  }
}

function matchingLessons() {
  const grade = byId('grade').value;
  const subject = byId('subject').value;
  const terms = byId('search').value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  return [...catalog.values()].filter(lesson => (!grade || String(lesson.grade) === grade)
    && (!subject || lesson.category === subject) && terms.every(term => lesson.searchText.includes(term)));
}

function renderLessonList() {
  const matches = matchingLessons();
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  byId('result-count').textContent = matches.length ? `${number.format(matches.length)} 題` : '該当する演習がありません。';
  byId('page-number').textContent = `${page + 1} / ${pages}`;
  byId('previous-page').disabled = page === 0;
  byId('next-page').disabled = page + 1 >= pages;
  byId('lesson-list').replaceChildren(...matches.slice(page * pageSize, (page + 1) * pageSize).map(lesson => {
    const link = element('a');
    link.href = caseLink(lesson.id).href;
    link.dataset.lesson = lesson.id;
    link.append(element('strong', lesson.title), element('span', `${lesson.grade}級　${lesson.category}`));
    const item = element('li');
    item.append(link);
    return item;
  }));
  syncSelectedLink();
}

function setSubjects() {
  const field = byId('subject');
  const selection = field.value;
  const grade = byId('grade').value;
  const subjects = new Set([...catalog.values()]
    .filter(lesson => !grade || String(lesson.grade) === grade).map(lesson => lesson.category));
  field.replaceChildren(new Option('すべて', ''), ...[...subjects].map(subject => new Option(subject)));
  field.value = subjects.has(selection) ? selection : '';
}

function selectFromUrl() {
  const requested = new URL(location.href).searchParams.get('lesson');
  const id = catalog.has(requested) ? requested : evidence.lessons[0].id;
  const index = matchingLessons().findIndex(lesson => lesson.id === id);
  if (index >= 0) page = Math.floor(index / pageSize);
  renderLessonList();
  return showCase(id);
}

function bindExplorer() {
  const resetList = () => {
    page = 0;
    renderLessonList();
  };
  byId('search').addEventListener('input', resetList);
  byId('subject').addEventListener('change', resetList);
  byId('grade').addEventListener('change', () => {
    setSubjects();
    resetList();
  });
  for (const [id, offset] of [['previous-page', -1], ['next-page', 1]]) {
    byId(id).addEventListener('click', () => {
      page += offset;
      renderLessonList();
    });
  }
  byId('lesson-list').addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', link.href);
    void showCase(link.dataset.lesson, true);
  });
  window.addEventListener('popstate', () => void selectFromUrl());
  for (const tab of tabs) {
    tab.addEventListener('click', () => showTab(tab));
    tab.addEventListener('keydown', event => {
      const index = tabs.indexOf(activeTab);
      const next = {
        ArrowLeft: tabs[(index - 1 + tabs.length) % tabs.length],
        ArrowRight: tabs[(index + 1) % tabs.length],
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!next) return;
      event.preventDefault();
      showTab(next, true);
    });
  }
}

function renderRecord() {
  const { run } = evidence;
  byId('run-time').textContent = `${date.format(new Date(run.startedAt))}（日本時間）に実行 · ${run.passed}件通過`;
  byId('core-digest').textContent = run.coreBinarySha256;
  byId('core-checks').replaceChildren(...run.coreChecks.map(check => {
    const item = element('li');
    const lines = check.output.split('\n');
    if (lines.length > 2) {
      const details = element('details');
      const summary = element('summary', check.name);
      summary.append(element('span', lines.at(-1), 'check-output'));
      details.append(summary, element('pre', check.output, 'check-output'));
      item.append(details);
    } else {
      item.append(element('strong', check.name), element('span', check.output || '完了', 'check-output'));
    }
    return item;
  }));
  const revisions = [
    ['Lean', run.leanToolchain], ['Core', run.revisions.core],
    ['Tools', run.revisions.tools], ['Tools Test', run.revisions.test],
  ];
  byId('revisions').replaceChildren(...revisions.map(([label, revision]) => {
    const value = typeof revision === 'string' ? revision : revision.sha.slice(0, 10);
    const code = element('code', value);
    const detail = element('dd');
    detail.append(code);
    if (typeof revision !== 'string') {
      code.title = revision.sha;
      if (revision.dirty) detail.append('（作業ツリーに差分あり）');
    }
    const group = element('div');
    group.append(element('dt', label), detail);
    return group;
  }));
  byId('syllabus-source').href = evidence.sourceUrl;
  for (const item of document.querySelectorAll('[data-test-file]')) {
    const count = evidence.tests.filter(test => test.file === item.dataset.testFile).length;
    item.insertBefore(element('p', `${count}件のテスト通過`, 'test-count'), item.querySelector('a'));
  }
}

async function start() {
  evidence = await fetchJson('./data/index.json');
  if (evidence.schemaVersion !== 1 || !evidence.lessons.length) throw new Error('Invalid evidence index');
  const topicNames = new Map(evidence.topics.map(topic => [topic.id, `${topic.title} ${topic.section}`]));
  catalog = new Map(evidence.lessons.map(lesson => {
    const topics = lesson.topicIds.map(id => topicNames.get(id)).join(' ');
    const searchText = [lesson.title, lesson.category, lesson.id, topics].join(' ').normalize('NFKC').toLowerCase();
    return [lesson.id, { ...lesson, searchText }];
  }));
  for (const link of document.querySelectorAll('[data-worksheet]')) {
    link.href = worksheetLink(link.dataset.worksheet);
    link.hidden = false;
  }
  byId('edition').textContent = `日商簿記 ${evidence.edition}`;
  const questions = evidence.lessons.reduce((sum, lesson) => sum + lesson.questions, 0);
  for (const [id, count, unit] of [
    ['total-lessons', evidence.lessons.length, '題'], ['total-questions', questions, '問'],
    ['total-tests', evidence.run.passed, '件'], ['total-positions', evidence.officialPositions, '項番'],
  ]) {
    byId(id).replaceChildren(number.format(count), element('span', unit));
  }
  byId('lesson-title').tabIndex = -1;
  renderRecord();
  setSubjects();
  bindExplorer();
  byId('load-state').hidden = true;
  byId('evidence').hidden = false;
  await selectFromUrl();
}

start().catch(error => {
  byId('load-state').textContent = '検証データを読み込めませんでした。サイトを再読み込みしてください。';
  console.error(error);
});
