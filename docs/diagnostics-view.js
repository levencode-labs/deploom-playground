'use strict';
(() => {
  const { t } = window.Lab;
  const model = window.LabDiagnostics;
  const input = document.getElementById('diagnostic-file');
  const clear = document.getElementById('diagnostic-clear');
  const message = document.getElementById('diagnostic-message');
  const output = document.getElementById('diagnostic-report');
  let generation = 0;
  const absent = () => t('Не записано', 'Not recorded');
  const label = (ru, en) => t(ru, en);
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  function badge(status) {
    const element = node('span', status ?? absent(), 'diagnostic-status');
    element.dataset.tone = ['READY', 'MATCHES_RELEASE_INVENTORY'].includes(status) ? 'ready' :
      ['INCOMPATIBLE', 'INVALID_SIGNATURE', 'INTEGRITY_REJECTED'].includes(status) ? 'error' : 'attention';
    return element;
  }

  function facts(rows) {
    const list = node('dl', undefined, 'diagnostic-facts');
    for (const [title, value] of rows) {
      const row = node('div');
      row.append(node('dt', title), node('dd', value === null || value === undefined ? absent() : String(value)));
      list.append(row);
    }
    return list;
  }

  function section(title, className = '') {
    const element = node('section', undefined, 'panel ' + className);
    element.append(node('h2', title));
    return element;
  }

  function reportedTime(value) {
    // The backend's numeric timestamps are epoch seconds. Formatting does not
    // recalculate freshness; retain the exact original number alongside UTC.
    return typeof value === 'number' ? value + ' · ' + new Date(value * 1000).toISOString() : value;
  }

  function addDiagnosis(parent, value) {
    if (value.code) parent.append(node('code', value.code));
    if (value.explanation) parent.append(node('p', value.explanation));
    if (value.nextAction) {
      const action = node('p', undefined, 'diagnostic-next');
      action.append(node('strong', label('Следующее действие: ', 'Next action: ')), document.createTextNode(value.nextAction));
      parent.append(action);
    }
  }

  function history(value) {
    const details = node('details', undefined, 'diagnostic-history');
    details.append(node('summary', label('Последняя попытка обновления', 'Last refresh attempt')));
    if (!value) {
      details.append(node('p', absent(), 'hint'));
      return details;
    }
    details.append(facts([
      [label('Состояние попытки', 'Attempt status'), value.status],
      [label('Причина', 'Reason'), value.reason],
      [label('Время попытки', 'Attempted at'), value.attemptedAt],
    ]));
    if (value.explanation) details.append(node('p', value.explanation));
    if (value.nextAction) details.append(node('p', value.nextAction, 'diagnostic-next'));
    const observed = value.observations;
    if (observed) {
      details.append(node('p', label('Назначение истории: ', 'History authority: ') + (observed.authority ?? absent()), 'hint'));
      if (Number.isSafeInteger(observed.total) && observed.total >= observed.events.length) {
        details.append(node('p', label('Показано событий ', 'Events shown ') + observed.events.length + ' / ' + observed.total, 'hint'));
      }
      if (observed.failure) {
        details.append(facts([
          [label('Категория ошибки', 'Failure category'), observed.failure.category],
          [label('Механизм', 'Mechanism'), observed.failure.mechanism],
          ['HTTP', observed.failure.httpStatus],
        ]));
      }
      const events = node('ol', undefined, 'diagnostic-events');
      for (const event of observed.events) {
        const parts = [];
        if (event.httpStatus !== undefined) parts.push('HTTP ' + event.httpStatus);
        if (event.category) parts.push(event.category);
        if (event.mechanism) parts.push(event.mechanism);
        if (event.resourceSha256) parts.push('SHA-256 ' + event.resourceSha256);
        events.append(node('li', parts.join(' · ') || absent()));
      }
      if (events.childElementCount) details.append(events);
      if (observed.truncated) details.append(node('p', label('Журнал ограничен; показаны сохранённые события.', 'The log is bounded; only retained events are shown.'), 'hint'));
    }
    return details;
  }

  function render(report) {
    const fragment = document.createDocumentFragment();
    const summary = section(label('Состояние из отчёта', 'Reported state'), 'diagnostic-summary');
    summary.id = 'diagnostic-summary';
    summary.append(badge(report.status));
    summary.append(node('p', label('Это снимок на момент экспорта. Проверку приложения и текущего выпуска издателя он не подтверждает.', 'This is a snapshot at export time. It does not confirm application checks or the publisher’s current release.'), 'hint'));
    summary.append(facts([
      [label('Формат', 'Format'), 'schema ' + report.schemaVersion + ' · diagnostic ' + (report.diagnosticVersion ?? label('прежний', 'legacy'))],
      [label('Назначение', 'Authority'), report.authority],
      [label('Локальные знания', 'Local knowledge'), report.knowledgeStates.local.status],
      [label('Контрольная ревизия', 'Rollout baseline'), report.comparison.referenceRevision === undefined ?
        absent() : 'r' + report.comparison.referenceRevision + ' · ' + (report.comparison.status ?? absent())],
      [label('Отставание в ревизиях', 'Revision gap'), report.comparison.revisionGap ?? absent()],
      [label('Поддержка условий v4', 'Typed reader'), report.comparison.typedReader ?? absent()],
      [label('Подготовленные знания', 'Prepared knowledge'), report.knowledgeStates.prepared.status],
      [label('Публикация издателя', 'Publisher edition'), report.knowledgeStates.published.status],
      [label('Выбранный snapshot', 'Selected snapshot'), report.selectedKnowledgeSnapshot.schema === undefined ? absent() :
        'v' + report.selectedKnowledgeSnapshot.schema + ' · ' + (report.selectedKnowledgeSnapshot.revision ?? report.selectedKnowledgeSnapshot.edition ?? absent())],
    ]));
    fragment.append(summary);

    const runtime = report.runtime;
    const grid = node('div', undefined, 'diagnostic-grid');
    const runtimeCard = section(label('Запущенный runtime', 'Running runtime'));
    runtimeCard.id = 'diagnostic-runtime';
    runtimeCard.append(badge(runtime.status), facts([
      ['CLI', report.cli.version], ['MCP', runtime.mcpVersion], ['Core', runtime.coreVersion],
      ['Python', runtime.pythonVersion], [label('Загрузка', 'Loading source'), runtime.loadingSource],
      [label('Core pin', 'Core pin'), runtime.coreRevision], [label('Целостность Core', 'Core integrity'), runtime.coreIntegrity],
      [label('Происхождение установки', 'Install origin'), runtime.installOrigin.kind],
      [label('Подтверждение происхождения', 'Origin assurance'), runtime.installOrigin.assurance],
      [label('Проверка публикации', 'Publication check'), runtime.installOrigin.publication ?? runtime.sourceIdentity.publication],
    ]));
    if (runtime.reasons.length) runtimeCard.append(node('p', runtime.reasons.join(' · '), 'hint'));
    const identity = node('details');
    identity.append(node('summary', label('Идентичность исходников и артефакта', 'Source and artifact identity')), facts([
      [label('MCP revision', 'MCP revision'), runtime.sourceIdentity.revision],
      [label('Подтверждение', 'Assurance'), runtime.sourceIdentity.assurance],
      ['Manifest SHA-256', runtime.sourceIdentity.manifestSha256],
      ['Archive SHA-256', runtime.sourceIdentity.archiveSha256 ?? runtime.installOrigin.archiveSha256],
      ['Core inventory SHA-256', runtime.coreInventorySha256],
      ['MCP pin', runtime.expectedPins.mcp], ['Core pin', runtime.expectedPins.core], ['Wheel pin', runtime.expectedPins.wheel],
    ]));
    runtimeCard.append(identity);
    const skillCard = section('Skill');
    skillCard.id = 'diagnostic-skill';
    skillCard.append(badge(runtime.skill.status), facts([
      [label('Версия контракта', 'Contract version'), runtime.skill.contractVersion],
      [label('Проверено файлов', 'Verified files'), runtime.skill.verifiedFiles],
      [label('Загрузка клиентом', 'Loaded by client'), runtime.skill.loadedByClient],
      ['Bundle SHA-256', runtime.skill.bundleSha256], ['Manifest SHA-256', runtime.skill.manifestSha256],
    ]));
    skillCard.append(node('p', label('Проверка файлов Skill и наблюдение его загрузки клиентом — отдельные поля.', 'Skill file verification and observed client activation are separate fields.'), 'hint'));
    grid.append(runtimeCard, skillCard);
    fragment.append(grid);

    const sources = section(label('Источники по отдельности', 'Independent sources'));
    sources.id = 'diagnostic-sources';
    sources.append(node('p', label('Объявленные менеджеры и число записей не подтверждают поддержку платформ, браузеров или вашего приложения.',
      'Manager declarations and record counts do not establish platform, browser or receiving-application support.'), 'hint'));
    if (!report.sources.length) sources.append(node('p', label('Источник не был проверен в этом отчёте. Следуйте следующему действию ниже.', 'No source was inspected in this report. Follow the next action below.')));
    const axisLabels = {
      signature: label('Подпись', 'Signature'), signatureScope: label('Что подписано', 'Signature scope'),
      publicationSignature: label('Подпись срока публикации', 'Publication window signature'),
      freshness: label('Срок действия', 'Freshness'),
      completeness: label('Полнота', 'Completeness'), scope: label('Охват', 'Scope'), matching: label('Совпадения', 'Matching'),
    };
    for (const [index, source] of report.sources.entries()) {
      const card = node('article', undefined, 'diagnostic-source');
      card.dataset.source = source.name;
      const heading = node('div', undefined, 'diagnostic-source-heading');
      const title = node('h3', source.name);
      title.id = 'diagnostic-source-' + index;
      card.setAttribute('aria-labelledby', title.id);
      heading.append(title, badge(source.status));
      card.append(heading);
      if (source.reason) card.append(node('p', source.reason, 'hint'));
      if (source.dimensions) {
        const dimensions = node('dl', undefined, 'diagnostic-axes');
        for (const axis of model.axes) {
          const row = node('div');
          row.dataset.dimension = axis;
          row.append(node('dt', axisLabels[axis]), node('dd', source.dimensions[axis] ?? absent()));
          dimensions.append(row);
        }
        card.append(dimensions);
      } else {
        card.append(node('p', label('Независимые поля не записаны этой версией диагностики.', 'This diagnostic version did not record independent dimensions.'), 'hint'));
        card.append(facts([
          [label('Подпись в прежнем отчёте', 'Legacy signature field'), source.signatureVerified ?? source.signatureStatus],
          [label('Срок действия в прежнем отчёте', 'Legacy freshness field'), source.freshness],
          [label('Полнота в прежнем отчёте', 'Legacy completeness field'), source.completeness],
        ]));
      }
      addDiagnosis(card, source.diagnosis);
      const times = node('div', undefined, 'diagnostic-source-times');
      times.append(node('h4', label('Время из отчёта', 'Reported times')), facts([
        [label('Начало подписанного окна', 'Signed window issued at'), reportedTime(source.issuedAt)],
        [label('Окончание срока', 'Expires at'), reportedTime(source.expiresAt)],
        [label('Опубликовано', 'Published at'), reportedTime(source.publishedAt)],
        [label('Проверено локально', 'Checked locally at'), reportedTime(source.checkedAt)],
      ]));
      card.append(times);
      const coverage = node('div', undefined, 'diagnostic-source-coverage');
      coverage.append(node('h4', label('Заявленный охват источника', 'Reported source coverage')));
      if (source.coverage) {
        const c = source.coverage;
        coverage.append(facts([
          [label('Пакетов', 'Packages'), c.packages],
          [label('Объявленные менеджеры', 'Declared managers'), c.declaredManagers?.join(', ') || (c.declaredManagers ? '[]' : undefined)],
          [label('Уровни evidence: число записей', 'Evidence levels: record counts'), c.evidenceLevels ?
            Object.entries(c.evidenceLevels).map(([level, count]) => level + ': ' + count).join('\n') || '{}' : undefined],
          [label('Проверка получателя', 'Recipient verification'), c.recipientVerification],
          [label('Native-платформы', 'Native platforms'), c.nativePlatformCoverage],
          [label('Браузеры', 'Browsers'), c.browserCoverage],
        ]));
      } else coverage.append(node('p', absent(), 'hint'));
      card.append(coverage);
      const identityRows = [];
      for (const [key, title] of [['revision', label('Редакция', 'Revision')], ['edition', label('Выпуск', 'Edition')],
        ['records', label('Записей', 'Records')], ['packages', label('Пакетов', 'Packages')],
        ['sha256', 'SHA-256'], ['indexSha256', 'Index SHA-256'], ['signatureDomain', 'Signature domain']]) {
        if (source[key] !== undefined) identityRows.push([title, source[key]]);
      }
      if (identityRows.length) card.append(facts(identityRows));
      card.append(history(source.lastRefresh));
      sources.append(card);
    }
    fragment.append(sources);

    if (report.knowledgeQuery) {
      const query = section(label('Запрос знаний', 'Knowledge query'));
      query.id = 'diagnostic-query';
      query.append(badge(report.knowledgeQuery.status));
      addDiagnosis(query, report.knowledgeQuery.diagnosis);
      query.append(facts([[label('Совпадений', 'Matching count'), report.knowledgeQuery.matchingCount],
        ['Snapshot schema', report.knowledgeQuery.snapshotSchema], ['Snapshot SHA-256', report.knowledgeQuery.snapshotSha256]]));
      fragment.append(query);
    }
    const next = section(label('Следующие действия из отчёта', 'Reported next actions'));
    next.id = 'diagnostic-actions';
    const actions = node('ol', undefined, 'diagnostic-actions');
    for (const action of report.nextActions) {
      const item = node('li');
      item.append(node('code', [action.source, action.code, action.reason].filter(Boolean).join(' · ')), node('span', action.action ?? absent()));
      actions.append(item);
    }
    if (actions.childElementCount) next.append(actions);
    else next.append(node('p', label('Дополнительные действия не записаны.', 'No additional actions were recorded.')));
    fragment.append(next);
    output.replaceChildren(fragment);
    output.hidden = false;
  }

  function reset() {
    generation++;
    input.value = '';
    output.replaceChildren();
    output.hidden = true;
    message.textContent = '';
    delete message.dataset.error;
    clear.disabled = true;
  }
  clear.addEventListener('click', reset);
  input.addEventListener('change', async () => {
    const file = input.files[0];
    const current = ++generation;
    output.replaceChildren();
    output.hidden = true;
    delete message.dataset.error;
    clear.disabled = !file;
    if (!file) { message.textContent = ''; return; }
    message.textContent = label('Чтение локального файла…', 'Reading local file…');
    try {
      if (file.size > model.MAX_BYTES) throw Object.assign(new Error(), { code: 'REPORT_TOO_LARGE' });
      const raw = await file.text();
      if (current !== generation) return;
      const report = model.parse(raw);
      render(report);
      message.textContent = label('Открыт локальный отчёт: ', 'Opened local report: ') + file.name;
    } catch (error) {
      if (current !== generation) return;
      const messages = {
        REPORT_TOO_LARGE: label('Файл больше 128 КиБ. Экспортируйте ограниченный JSON диагностики.', 'The file exceeds 128 KiB. Export the bounded diagnostic JSON.'),
        REPORT_INVALID_JSON: label('Не удалось прочитать JSON. Экспортируйте его с флагом --json.', 'The file is not valid JSON. Export it with --json.'),
        REPORT_VERSION_UNSUPPORTED: label('Версия отчёта не поддерживается. Нужен installed-state schemaVersion 1.', 'This report version is unsupported. Use installed-state schemaVersion 1.'),
        REPORT_INVALID_SHAPE: label('Это не локальный отчёт installed-state. Выполните deploom diagnose --json.', 'This is not a local installed-state report. Run deploom diagnose --json.'),
      };
      message.textContent = messages[error.code] || label('Формат или размер полей отчёта не поддерживается. Экспортируйте диагностику снова.', 'The report fields or structure are unsupported. Export the diagnostic again.');
      message.dataset.error = 'true';
    }
  });
})();
