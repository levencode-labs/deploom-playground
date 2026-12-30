'use strict';
(() => {
  const {t} = window.Lab;
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const title = row => t('Вариант ', 'Option ') + row.number;
  const number = value => value ?? '—';
  function card(row) {
    const article = el('article', undefined, 'trial-card' + (row.first ? ' preferred' : ''));
    const heading = el('div', undefined, 'trial-heading');
    const status = row.blocked ? t('Заблокирован', 'Blocked') :
      row.next ? t('Проверить следующим', 'Check next') :
      !row.cost ? t('Нет замера', 'Unmeasured') :
      row.first ? t('Первый для разбора', 'Review first') : t('Есть замер', 'Measured');
    heading.append(el('h3', title(row)), el('span', status));
    article.append(heading);
    for (const target of row.targets) {
      const line = el('div', undefined, 'trial-target');
      line.append(el('strong', target.name), el('code', (target.from || '?') + ' → ' + target.to));
      article.append(line);
    }
    const stats = el('dl');
    for (const [label, value] of [
      [t('Ошибок до','Errors before'), row.baseline],
      [t('После','After'), row.cost?.candidate],
      [t('Новых','New'), row.cost?.added],
      [t('Файлов','Files'), row.cost?.affectedFiles],
      [t('Групп ошибок','Error groups'), row.cost?.groups],
      [t('Изменений в lock','Lock changes'), row.slots]
    ]) {
      const pair = el('div');
      pair.append(el('dt', label), el('dd', number(value)));
      stats.append(pair);
    }
    article.append(stats);
    if (row.blocked) article.append(el('p',t('Проверьте причину отказа в replan. Вариант исключён из сравнения.',
      'Check the blocker in replan. This option is excluded from ranking.')));
    else if (!row.cost) article.append(el('p', t('Нужен отдельный замер verify-trial.', 'Run a separate verify-trial check.')));
    else if (row.examples.length) {
      const locations = el('details');
      locations.append(el('summary',t('Где появились ошибки','Where new errors appear')));
      for (const example of row.examples) locations.append(el('code', example));
      article.append(locations);
    }
    return article;
  }
  function decision({mode, rows, total}) {
    if (!total) return [t('Нет доступных вариантов', 'No reviewable options'),
      t('Разберите причины отказа в replan и повторите поиск.', 'Check the blockers in replan and repeat the search.')];
    if (mode === 'INCOMPLETE') {
      const n = rows.find(row => row.next).number;
      return [t('Сравнение пока неполное', 'Comparison incomplete'),
        t('Проверьте вариант ' + n + ' с тем же tsconfig. До этого выбрать лучший вариант нельзя.',
          'Check option ' + n + ' with the same tsconfig. There is no preference yet.')];
    }
    const [a,b] = rows;
    const headline = t('Сначала разберите вариант ', 'Review option ') + a.number + t('', ' first');
    if (total === 1) return [headline,t('Только один вариант доступен для проверки.', 'Only one option is reviewable.')];
    const fields = [['candidate','Ошибок после обновления','Remaining errors'], ['added','Новых ошибок','New errors'],
      ['affectedFiles','Затронуто файлов','Affected files'], ['groups','Групп ошибок','Error groups']];
    for (const [key,ru,en] of fields) {
      if (a.cost[key] < b.cost[key]) {
        return [headline,t(ru,en) + ' — ' + a.cost[key] + t(' против ', ' vs ') + b.cost[key] +
          t(' у варианта ', ' for option ') + b.number + '.'];
      }
    }
    return [headline,t('По ошибкам ничья. Сохранён порядок replan по объёму изменений.',
      'Diagnostics are tied. The original replan order by scope and lock changes is preserved.')];
  }
  function show(data, sample) {
    const model = window.Trials.compare(data);
    $('origin').textContent = sample ? t('Учебный пример','Sample data') : t('Локальные данные','Local files');
    $('progress').textContent = t('Замеров ', 'Measured ') + model.measured + ' / ' + model.total;
    [$('verdict').textContent, $('reason').textContent] = decision(model);
    $('alternatives').replaceChildren(...model.rows.map(card));
    $('limits').textContent = (model.details < model.measured ?
      t('Для части замеров есть только сводка replan. ', 'Some measurements only have a replan summary. ') : '') +
      t('Прочерк и знак вопроса означают, что данных нет. Число файлов относится к новым ошибкам.',
        'A dash or question mark means no data. File counts cover new diagnostics.');
    $('message').textContent = '';
    $('result').hidden = false;
  }
  let generation = 0;
  function reset(active) {
    $('files').value = '';
    $('result').hidden = true;
    for (const id of ['origin','progress','verdict','reason','alternatives','limits','message']) $(id).replaceChildren();
    for (const id of ['complete','partial']) $(id).setAttribute('aria-pressed', String(active === id));
    return ++generation;
  }
  function demo(kind) {
    reset(kind);
    show(window.Trials.example(kind), true);
  }
  $('open').onclick = () => $('files').click();
  $('clear').onclick = () => {
    reset();
    $('message').textContent = t('Откройте JSON или выберите пример.', 'Open JSON files or select an example.');
  };
  for (const id of ['complete','partial']) $(id).onclick = () => demo(id);
  $('files').onchange = async () => {
    const files = Array.from($('files').files);
    if (!files.length) return;
    const token = reset();
    if (files.length > 9 || files.some(f => f.size > 4 * 1024 ** 2) ||
        files.reduce((n,f) => n + f.size, 0) > 16 * 1024 ** 2) {
      $('message').textContent = t('До 9 файлов, по 4 МиБ, всего до 16 МиБ.', 'Up to 9 files, 4 MiB each, 16 MiB total.');
      return;
    }
    $('message').textContent = t('Читаю отчёты…','Reading reports…');
    try {
      const reports = [];
      for (const file of files) {
        const source = await file.text();
        if (token !== generation) return;
        reports.push(JSON.parse(source));
      }
      show(reports, false);
    } catch (error) {
      if (token !== generation) return;
      $('message').textContent = error.message === 'BASELINE' ?
        t('Разные исходные условия. Повторите замеры на одном проекте с теми же инструментами и tsconfig.',
          'Different baselines. Repeat the checks on one project with the same tools and tsconfig.') :
        t('Не удалось сопоставить отчёты. Выберите один JSON replan и соответствующие ему замеры.',
          'Reports do not match. Choose one replan JSON and its matching trials.');
    }
  };
  demo('complete');
})();
