import { element } from './dom.js';
import { renderKeyValues, renderLessonPanel } from './lesson-view.js';

const byId = id => document.getElementById(id);
const normalizeSearch = value => value.normalize('NFKC').toLowerCase();
const number = new Intl.NumberFormat('ja-JP');
const seconds = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Tokyo',
});
const tabs = [...document.querySelectorAll('[role="tab"]')];
const pageSize = 7;

let evidence;
let catalog;
let page = 0;
let currentId;
let currentCase;
let lessonRequest;
let activeTab = tabs[0];

async function fetchJson(path, signal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`Could not load ${path}: HTTP ${response.status}`);
  return response.json();
}

function showTab(tab, focus = false) {
  activeTab = tab;
  for (const candidate of tabs) {
    const selected = candidate === tab;
    candidate.setAttribute('aria-selected', String(selected));
    candidate.tabIndex = selected ? 0 : -1;
  }
  const panel = byId('lesson-panel');
  panel.setAttribute('aria-labelledby', tab.id);
  if (currentCase) renderLessonPanel(panel, tab.dataset.tab, currentCase);
  if (focus) tab.focus();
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

function renderLesson(summary, result) {
  byId('lesson-description').textContent = result.lesson.description ?? '';
  byId('tab-questions').textContent = summary.questions ? `確認問題 ${summary.questions}問` : '確認問題';
  const source = byId('lesson-source');
  source.textContent = result.lesson.source.label;
  source.href = result.lesson.source.url;
  const duration = seconds.format(summary.durationMs / 1000);
  byId('lesson-duration').textContent = `Playwrightで照合済み · ${duration}秒`;
  renderKeyValues(byId('key-values'), result);
  currentCase = result;
  showTab(tabs[0]);
  byId('lesson-status').textContent = '';
  byId('lesson-detail').hidden = false;
}

async function showCase(id, reveal = false) {
  const summary = catalog.get(id);
  if (!summary) return;
  if (id === currentId && (currentCase || lessonRequest)) {
    if (reveal) byId('lesson-title').focus();
    return;
  }

  lessonRequest?.abort();
  const request = new AbortController();
  lessonRequest = request;
  currentId = id;
  currentCase = undefined;
  byId('lesson-category').textContent = `${summary.grade}級　${summary.category}`;
  byId('lesson-title').textContent = summary.title;
  byId('lesson-description').textContent = '';
  byId('open-lesson').href = worksheetLink(`?lesson=${encodeURIComponent(id)}`);
  byId('lesson-detail').hidden = true;
  byId('lesson-status').textContent = '演習の結果を読み込んでいます。';
  syncSelectedLink();
  if (reveal) byId('lesson-title').focus();
  try {
    const result = await fetchJson(`./data/lessons/${encodeURIComponent(id)}.json`, request.signal);
    if (!request.signal.aborted) renderLesson(summary, result);
  } catch (error) {
    if (request.signal.aborted) return;
    currentCase = undefined;
    byId('lesson-status').textContent = 'この演習の結果を読み込めませんでした。演習を選び直してください。';
    console.error(error);
  } finally {
    if (lessonRequest === request) lessonRequest = undefined;
  }
}

function matchingLessons() {
  const grade = byId('grade').value;
  const subject = byId('subject').value;
  const terms = normalizeSearch(byId('search').value).trim().split(/\s+/).filter(Boolean);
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
    if (link.href !== location.href) history.pushState(null, '', link.href);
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
    const searchText = normalizeSearch([lesson.title, lesson.category, lesson.id, topics].join(' '));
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
