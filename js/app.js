/* 보험영업 기반관리 - 화면 로직 */
(function () {
  'use strict';
  const C = window.Core;
  const P = window.Playbook;
  const STORAGE_KEY = 'insurance-sales-base-v1';

  // ── 상태 ────────────────────────────────────────────────────
  let state = load();
  let currentView = 'dashboard';
  let custMode = 'table';
  let editingId = null;

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return C.emptyState();
      const data = JSON.parse(raw);
      if (C.validateBackup(data)) return C.emptyState();
      return Object.assign(C.emptyState(), data, { goals: Object.assign({}, C.DEFAULT_GOALS, data.goals) });
    } catch (e) {
      console.error('저장 데이터 읽기 실패', e);
      return C.emptyState();
    }
  }

  function save() {
    state.savedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      toast('저장 실패: 브라우저 저장공간을 확인하세요.');
      console.error(e);
    }
  }

  const today = () => C.toISODate(new Date());
  const thisMonth = () => today().slice(0, 7);
  const $ = sel => document.querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const stageLabel = id => (C.STAGES.find(s => s.id === id) || {}).label || id;
  const typeLabel = id => (C.ACTIVITY_TYPES.find(t => t.id === id) || {}).label || id;
  const findCustomer = id => state.customers.find(c => c.id === id);
  const won = n => (Number(n) || 0).toLocaleString('ko-KR') + '원';

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function stageBadge(id) {
    const cls = id === 'contract' ? 'ok' : id === 'hold' ? 'gray' : id === 'application' || id === 'proposal' ? 'warn' : '';
    return `<span class="badge ${cls}">${esc(stageLabel(id))}</span>`;
  }

  function options(list, selected, emptyLabel) {
    return (emptyLabel != null ? `<option value="">${esc(emptyLabel)}</option>` : '') +
      list.map(o => `<option value="${esc(o.value)}"${o.value === selected ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  }

  const customerOptions = () => state.customers
    .slice().sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    .map(c => ({ value: c.id, label: c.name + (c.phone ? ' · ' + c.phone.slice(-4) : '') }));

  // ── 탭 ──────────────────────────────────────────────────────
  document.querySelectorAll('nav.tabs button').forEach(btn => {
    btn.addEventListener('click', () => show(btn.dataset.view));
  });

  function show(view) {
    currentView = view;
    document.querySelectorAll('nav.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.view === view)));
    document.querySelectorAll('section.view').forEach(s => { s.hidden = s.id !== 'view-' + view; });
    render();
  }

  function render() {
    ({ dashboard: renderDashboard, customers: renderCustomers, activities: renderActivities,
      coverage: renderCoverage, playbook: renderPlaybook, settings: renderSettings })[currentView]();
  }

  // ── 활동 추가 (공통) ─────────────────────────────────────────
  function addActivity(a) {
    const act = Object.assign({ id: C.uid('a'), date: today(), type: 'call', customerId: '', memo: '' }, a);
    state.activities.push(act);
    if (act.customerId) {
      const c = findCustomer(act.customerId);
      if (c && (!c.lastActivity || act.date > c.lastActivity)) c.lastActivity = act.date;
    }
    save();
    return act;
  }

  function recomputeLastActivity(customerId) {
    const c = findCustomer(customerId);
    if (!c) return;
    const dates = state.activities.filter(a => a.customerId === customerId).map(a => a.date).sort();
    c.lastActivity = dates.length ? dates[dates.length - 1] : '';
  }

  // ── 대시보드 ────────────────────────────────────────────────
  function renderDashboard() {
    const month = thisMonth();
    const custs = state.customers;
    const newThisMonth = custs.filter(c => C.monthKey(c.createdAt) === month).length;
    const contractsThisMonth = custs.filter(c => c.stage === 'contract' && C.monthKey(c.contractDate) === month);
    const premiumSum = contractsThisMonth.reduce((s, c) => s + (Number(c.premium) || 0), 0);
    const active = custs.filter(c => !['contract', 'hold'].includes(c.stage)).length;

    $('#dash-notice').innerHTML = custs.length === 0
      ? `<div class="notice">아직 고객이 없습니다. <b>고객·파이프라인</b>에서 명단을 만들거나, <b>목표·백업</b>에서 예시 데이터를 넣어 둘러보세요.</div>`
      : '';

    $('#dash-stats').innerHTML = [
      ['전체 고객', custs.length + '명'],
      ['진행 중 고객', active + '명'],
      ['이번 달 신규 명단', newThisMonth + '명'],
      [`이번 달 계약 ${contractsThisMonth.length}건`, won(premiumSum)],
    ].map(([l, n]) => `<div class="card stat"><div class="label">${esc(l)}</div><div class="num">${esc(n)}</div></div>`).join('');

    const tasks = C.todayTasks(custs, today());
    const icon = { followup: '📞', birthday: '🎂', ageChange: '⏰', anniversary: '📅', stale: '💤' };
    $('#dash-tasks').innerHTML = tasks.length
      ? tasks.slice(0, 30).map(t => `<li>
          <span aria-hidden="true">${icon[t.kind]}</span>
          <span class="who" data-open="${esc(t.customerId)}">${esc(t.name)}</span>
          <span class="muted" style="flex:1">${esc(t.text)}</span>
          ${t.kind === 'followup' ? `<button class="btn small" data-done="${esc(t.customerId)}">연락함</button>` : ''}
        </li>`).join('')
      : '<li class="empty">오늘 예정된 일이 없습니다. 명단에서 새로 연락할 사람을 골라보세요.</li>';

    const counts = C.countActivities(state.activities, month);
    const prog = C.goalProgress(counts, state.goals, today());
    const d = new Date();
    $('#dash-pace').textContent = `(${d.getMonth() + 1}월 ${d.getDate()}일 기준)`;
    $('#dash-kpi').innerHTML = prog.filter(p => p.goal > 0).map(p => {
      const cls = p.pct >= 100 ? 'ok' : p.behind ? 'warn' : '';
      return `<div class="kpi-row">
        <span>${esc(p.label)}</span>
        <div class="bar ${cls}" title="오늘까지 기대치 ${p.expected}"><span style="width:${Math.min(p.pct, 100)}%"></span></div>
        <span class="val">${p.done} / ${p.goal}</span>
      </div>`;
    }).join('') + '<p class="muted">주황색은 오늘까지의 페이스보다 뒤처진 항목입니다.</p>';

    $('#quick-acts').innerHTML = '<span class="muted">빠른 기록:</span>' +
      C.ACTIVITY_TYPES.map(t => `<button class="btn small" data-quick="${t.id}">+${esc(t.label)}</button>`).join('');

    const f = C.funnel(custs);
    $('#dash-funnel').innerHTML = '<tr><th>단계</th><th class="num">현재</th><th class="num">누적 도달</th><th class="num">이전 단계 대비</th></tr>' +
      f.map((r, i) => `<tr><td>${esc(r.label)}</td><td class="num">${r.current}</td><td class="num">${r.reached}</td>
        <td class="num">${i === 0 ? '-' : r.rate + '%'}</td></tr>`).join('') +
      `<tr><td>보류</td><td class="num">${custs.filter(c => c.stage === 'hold').length}</td><td></td><td></td></tr>`;

    const bySource = C.SOURCES.map(s => {
      const list = custs.filter(c => c.source === s);
      const won_ = list.filter(c => c.stage === 'contract');
      return { s, n: list.length, k: won_.length, prem: won_.reduce((a, c) => a + (Number(c.premium) || 0), 0) };
    }).filter(r => r.n > 0);
    $('#dash-sources').innerHTML = bySource.length
      ? '<tr><th>경로</th><th class="num">고객</th><th class="num">계약</th><th class="num">계약률</th><th class="num">월보험료</th></tr>' +
        bySource.map(r => `<tr><td>${esc(r.s)}</td><td class="num">${r.n}</td><td class="num">${r.k}</td>
          <td class="num">${Math.round(r.k / r.n * 100)}%</td><td class="num">${won(r.prem)}</td></tr>`).join('')
      : '<tr><td class="empty">데이터 없음</td></tr>';
  }

  $('#view-dashboard').addEventListener('click', e => {
    const open = e.target.closest('[data-open]');
    if (open) return openCustomer(open.dataset.open);
    const done = e.target.closest('[data-done]');
    if (done) {
      const c = findCustomer(done.dataset.done);
      if (!c) return;
      const next = prompt(`${c.name}님 연락 완료. 다음 연락일을 입력하세요 (YYYY-MM-DD, 비우면 없음)`, C.addDays(today(), 7));
      if (next === null) return;
      if (next && !C.parseDate(next)) return toast('날짜 형식이 올바르지 않습니다.');
      c.nextContact = next;
      addActivity({ type: 'call', customerId: c.id, memo: '예정 연락 완료' });
      toast('기록했습니다.');
      render();
    }
    const quick = e.target.closest('[data-quick]');
    if (quick) {
      addActivity({ type: quick.dataset.quick });
      toast(typeLabel(quick.dataset.quick) + ' 1건 기록');
      render();
    }
  });

  // ── 고객 ────────────────────────────────────────────────────
  $('#cust-stage').innerHTML = options([{ value: 'all', label: '전체 단계' }].concat(C.STAGES.map(s => ({ value: s.id, label: s.label }))), 'all');
  $('#cust-search').addEventListener('input', renderCustomers);
  $('#cust-stage').addEventListener('change', renderCustomers);
  $('#cust-add').addEventListener('click', () => openCustomer(null));
  $('#cust-toggle').addEventListener('click', () => {
    custMode = custMode === 'table' ? 'pipeline' : 'table';
    $('#cust-toggle').textContent = custMode === 'table' ? '파이프라인 보기' : '표로 보기';
    renderCustomers();
  });
  $('#cust-csv').addEventListener('click', () => {
    download('고객명단_' + today() + '.csv', C.customersToCSV(state.customers), 'text/csv;charset=utf-8');
  });

  function renderCustomers() {
    const list = C.searchCustomers(state.customers, $('#cust-search').value, $('#cust-stage').value)
      .slice().sort((a, b) => (a.nextContact || '9999').localeCompare(b.nextContact || '9999') || a.name.localeCompare(b.name, 'ko'));
    const t = today();
    $('#cust-table-wrap').hidden = custMode !== 'table';
    $('#cust-pipeline').hidden = custMode !== 'pipeline';

    if (custMode === 'table') {
      $('#cust-table').innerHTML = list.length
        ? `<tr><th>이름</th><th>보험나이</th><th>단계</th><th>유입</th><th>다음 연락</th><th>최근 활동</th><th class="num">보장점수</th></tr>` +
          list.map(c => {
            const ia = C.insuranceAge(c.birth, t);
            const dd = c.nextContact ? C.daysBetween(t, c.nextContact) : null;
            const ncCls = dd == null ? '' : dd < 0 ? 'bad' : dd === 0 ? 'warn' : 'gray';
            const hasCov = c.coverage && Object.keys(c.coverage).length > 0;
            const score = hasCov ? C.coverageGap(c.coverage, state.coverageRec).score : null;
            return `<tr class="clickable" data-id="${esc(c.id)}">
              <td><b>${esc(c.name)}</b><br><span class="muted">${esc(c.job || '')}</span></td>
              <td>${ia == null ? '-' : ia + '세'}</td>
              <td>${stageBadge(c.stage)}</td>
              <td>${esc(c.source)}${c.referrer ? '<br><span class="muted">' + esc(c.referrer) + ' 소개</span>' : ''}</td>
              <td>${c.nextContact ? `<span class="badge ${ncCls}">${esc(c.nextContact)}</span>` : '<span class="muted">미정</span>'}</td>
              <td>${esc(c.lastActivity || '-')}</td>
              <td class="num">${score == null ? '<span class="muted">미점검</span>' : score + '점'}</td>
            </tr>`;
          }).join('')
        : '<tr><td class="empty">고객이 없습니다. "+ 고객 추가"로 명단을 만드세요.</td></tr>';
    } else {
      $('#cust-pipeline').innerHTML = C.STAGES.map(s => {
        const items = list.filter(c => c.stage === s.id);
        return `<div class="col" data-stage="${s.id}">
          <h3>${esc(s.label)} <span class="muted">${items.length}</span></h3>
          <div class="muted" style="font-size:.78rem">${esc(s.desc)}</div>
          ${items.map(c => `<div class="item" data-id="${esc(c.id)}">${esc(c.name)}
            <small>${c.nextContact ? '다음 연락 ' + esc(c.nextContact) : '다음 연락 미정'}</small></div>`).join('')}
        </div>`;
      }).join('');
    }
  }

  $('#view-customers').addEventListener('click', e => {
    const row = e.target.closest('[data-id]');
    if (row) openCustomer(row.dataset.id);
  });

  // 고객 편집 대화상자
  const dlg = $('#cust-dialog');
  const form = $('#cust-form');
  form.elements.source.innerHTML = options(C.SOURCES.map(s => ({ value: s, label: s })), '지인');
  form.elements.stage.innerHTML = options(C.STAGES.map(s => ({ value: s.id, label: s.label + ' — ' + s.desc })), 'prospect');

  function openCustomer(id) {
    editingId = id;
    const c = id ? findCustomer(id) : C.normalizeCustomer({ createdAt: today() });
    if (!c) return;
    $('#cust-dialog-title').textContent = id ? c.name + ' 고객' : '새 고객';
    ['name', 'phone', 'birth', 'gender', 'job', 'source', 'referrer', 'stage', 'nextContact', 'contractDate', 'memo']
      .forEach(k => { form.elements[k].value = c[k] || ''; });
    form.elements.premium.value = c.premium || '';
    form.elements.tags.value = (c.tags || []).join(', ');
    $('#cust-errors').textContent = '';
    $('#cust-delete').hidden = !id;
    $('#referrer-list').innerHTML = state.customers.map(x => `<option value="${esc(x.name)}">`).join('');
    $('#cust-extra').innerHTML = id ? customerExtra(c) : '';
    dlg.showModal();
    form.elements.name.focus();
  }

  function customerExtra(c) {
    const t = today();
    const acts = state.activities.filter(a => a.customerId === c.id).sort((a, b) => b.date.localeCompare(a.date));
    const referred = state.customers.filter(x => x.referrer && x.referrer === c.name && x.id !== c.id);
    const change = C.nextInsuranceAgeChange(c.birth, t);
    return `<hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
      ${c.birth ? `<p class="muted">만 ${C.age(c.birth, t)}세 · 보험나이 ${C.insuranceAge(c.birth, t)}세 · 다음 상령일 ${esc(change || '-')}</p>` : ''}
      ${referred.length ? `<p class="muted">이 고객이 소개한 사람: ${referred.map(x => esc(x.name)).join(', ')}</p>` : ''}
      <div class="toolbar">
        <select id="extra-type" aria-label="활동 종류">${options(C.ACTIVITY_TYPES.map(a => ({ value: a.id, label: a.label })), 'call')}</select>
        <input id="extra-memo" class="grow" placeholder="활동 메모" aria-label="활동 메모">
        <button class="btn" type="button" id="extra-add">활동 추가</button>
        <button class="btn" type="button" id="extra-cov">보장점검 열기</button>
      </div>
      <div class="table-wrap"><table>
        ${acts.length ? acts.slice(0, 20).map(a => `<tr><td>${esc(a.date)}</td><td>${esc(typeLabel(a.type))}</td><td>${esc(a.memo)}</td></tr>`).join('')
          : '<tr><td class="muted">활동 기록 없음</td></tr>'}
      </table></div>`;
  }

  $('#cust-extra').addEventListener('click', e => {
    if (e.target.id === 'extra-add') {
      addActivity({ type: $('#extra-type').value, memo: $('#extra-memo').value.trim(), customerId: editingId });
      $('#cust-extra').innerHTML = customerExtra(findCustomer(editingId));
      toast('활동을 기록했습니다.');
    }
    if (e.target.id === 'extra-cov') {
      const id = editingId;
      dlg.close();
      show('coverage');
      $('#cov-customer').value = id;
      renderCoverage();
    }
  });

  $('#cust-cancel').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => { if (currentView !== 'coverage') render(); });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const data = {};
    ['name', 'phone', 'birth', 'gender', 'job', 'source', 'referrer', 'stage', 'nextContact', 'contractDate', 'memo', 'premium', 'tags']
      .forEach(k => { data[k] = form.elements[k].value.trim(); });
    const errors = C.validateCustomer(data);
    if (errors.length) { $('#cust-errors').textContent = errors.join(' '); return; }
    if (data.stage === 'contract' && !data.contractDate) data.contractDate = today();

    if (editingId) {
      const c = findCustomer(editingId);
      const prevStage = c.stage;
      Object.assign(c, C.normalizeCustomer(Object.assign({}, c, data)));
      C.updateMaxStage(c);
      if (prevStage !== c.stage && c.stage === 'contract') addActivity({ type: 'contract', customerId: c.id, memo: '계약 성립' });
      const idx = state.customers.findIndex(x => x.id === editingId);
      state.customers[idx] = c;
    } else {
      const c = C.updateMaxStage(C.normalizeCustomer(Object.assign({ createdAt: today() }, data)));
      state.customers.push(c);
      if (c.source === '소개' || c.referrer) addActivity({ type: 'referral', customerId: c.id, memo: c.referrer ? c.referrer + '님 소개' : '' });
    }
    save();
    dlg.close();
    toast('저장했습니다.');
  });

  $('#cust-delete').addEventListener('click', () => {
    const c = findCustomer(editingId);
    if (!c || !confirm(`${c.name} 고객과 활동기록을 삭제할까요? 되돌릴 수 없습니다.`)) return;
    state.customers = state.customers.filter(x => x.id !== editingId);
    state.activities = state.activities.filter(a => a.customerId !== editingId);
    save();
    dlg.close();
    toast('삭제했습니다.');
  });

  // ── 활동기록 ────────────────────────────────────────────────
  const actForm = $('#act-form');
  actForm.elements.type.innerHTML = options(C.ACTIVITY_TYPES.map(a => ({ value: a.id, label: a.label })), 'call');
  $('#act-type-filter').innerHTML = options([{ value: '', label: '전체 종류' }].concat(C.ACTIVITY_TYPES.map(a => ({ value: a.id, label: a.label }))), '');
  $('#act-month').value = thisMonth();
  $('#act-month').addEventListener('change', renderActivities);
  $('#act-type-filter').addEventListener('change', renderActivities);

  actForm.addEventListener('submit', e => {
    e.preventDefault();
    if (!C.parseDate(actForm.elements.date.value)) return toast('날짜를 확인하세요.');
    addActivity({ date: actForm.elements.date.value, type: actForm.elements.type.value, customerId: actForm.elements.customerId.value, memo: actForm.elements.memo.value.trim() });
    actForm.elements.memo.value = '';
    toast('기록했습니다.');
    renderActivities();
  });

  function renderActivities() {
    if (!actForm.elements.date.value) actForm.elements.date.value = today();
    const sel = actForm.elements.customerId.value;
    actForm.elements.customerId.innerHTML = options(customerOptions(), sel, '(고객 없음)');
    const month = $('#act-month').value || thisMonth();
    const tf = $('#act-type-filter').value;
    const list = state.activities.filter(a => C.monthKey(a.date) === month && (!tf || a.type === tf))
      .sort((a, b) => b.date.localeCompare(a.date));
    const counts = C.countActivities(state.activities, month);
    $('#act-summary').textContent = C.ACTIVITY_TYPES.map(t => `${t.label} ${counts[t.id]}`).join(' · ');
    $('#act-table').innerHTML = list.length
      ? '<tr><th>날짜</th><th>종류</th><th>고객</th><th>메모</th><th></th></tr>' + list.map(a => {
        const c = findCustomer(a.customerId);
        return `<tr><td>${esc(a.date)}</td><td>${esc(typeLabel(a.type))}</td>
          <td>${c ? `<a href="#" data-open="${esc(c.id)}">${esc(c.name)}</a>` : '-'}</td>
          <td>${esc(a.memo)}</td><td><button class="btn small danger" data-del="${esc(a.id)}" aria-label="삭제">삭제</button></td></tr>`;
      }).join('')
      : '<tr><td class="empty">이 달의 기록이 없습니다.</td></tr>';
  }

  $('#act-table').addEventListener('click', e => {
    const open = e.target.closest('[data-open]');
    if (open) { e.preventDefault(); return openCustomer(open.dataset.open); }
    const del = e.target.closest('[data-del]');
    if (del) {
      const a = state.activities.find(x => x.id === del.dataset.del);
      state.activities = state.activities.filter(x => x.id !== del.dataset.del);
      if (a && a.customerId) recomputeLastActivity(a.customerId);
      save();
      renderActivities();
    }
  });

  // ── 보장점검 ────────────────────────────────────────────────
  $('#cov-customer').addEventListener('change', renderCoverage);
  $('#cov-print').addEventListener('click', () => window.print());

  function renderCoverage() {
    const sel = $('#cov-customer');
    const prev = sel.value;
    sel.innerHTML = options(customerOptions(), prev, '고객을 선택하세요');
    const c = findCustomer(sel.value);
    if (!c) {
      $('#cov-body').innerHTML = '<div class="card empty">고객을 선택하면 기존 보장을 입력하고 권장 기준과 비교할 수 있습니다.</div>';
      return;
    }
    const g = C.coverageGap(c.coverage, state.coverageRec);
    const statusBadge = r => r.status === 'ok' ? '<span class="badge ok">충분</span>'
      : r.status === 'short' ? '<span class="badge warn">부족</span>' : '<span class="badge bad">없음</span>';
    const t = today();
    $('#cov-body').innerHTML = `
      <div class="grid cols-4" style="margin-bottom:16px">
        <div class="card stat"><div class="label">${esc(c.name)}님 보장점수</div><div class="score">${g.score}점</div></div>
        <div class="card stat"><div class="label">충분</div><div class="num" style="color:var(--ok)">${g.okCount}</div></div>
        <div class="card stat"><div class="label">부족</div><div class="num" style="color:var(--warn)">${g.shortCount}</div></div>
        <div class="card stat"><div class="label">없음</div><div class="num" style="color:var(--bad)">${g.noneCount}</div></div>
      </div>
      <div class="card">
        <p class="muted">${c.birth ? `만 ${C.age(c.birth, t)}세 · 보험나이 ${C.insuranceAge(c.birth, t)}세 · 다음 상령일 ${esc(C.nextInsuranceAgeChange(c.birth, t))} · ` : ''}금액 단위: 만원 (가입 여부 항목은 체크)</p>
        <div class="table-wrap"><table class="cov-table">
          <tr><th>담보</th><th class="num">현재 가입</th><th class="num">권장 기준</th><th>상태</th><th style="width:30%">충족도</th><th class="num">부족분</th></tr>
          ${g.rows.map(r => `<tr>
            <td>${esc(r.label)}</td>
            <td class="num">${r.type === 'bool'
              ? `<input type="checkbox" data-cov="${r.id}" ${r.have > 0 ? 'checked' : ''} aria-label="${esc(r.label)} 가입">`
              : `<input type="number" min="0" step="10" data-cov="${r.id}" value="${r.have || ''}" aria-label="${esc(r.label)} 금액">`}</td>
            <td class="num">${r.type === 'bool' ? '가입' : esc(C.formatManwon(r.rec))}</td>
            <td>${statusBadge(r)}</td>
            <td><div class="bar ${r.status === 'ok' ? 'ok' : r.status === 'short' ? 'warn' : 'bad'}"><span style="width:${Math.round(r.ratio * 100)}%"></span></div></td>
            <td class="num">${r.gap > 0 ? esc(C.formatManwon(r.gap)) : '-'}</td>
          </tr>`).join('')}
        </table></div>
        <p class="muted" style="margin-top:10px">권장 기준은 <b>목표·백업</b> 탭에서 바꿀 수 있습니다. 이 표는 상담용 참고자료이며 실제 보장 내용은 약관·증권을 기준으로 확인하세요.</p>
      </div>`;
  }

  $('#cov-body').addEventListener('change', e => {
    const input = e.target.closest('[data-cov]');
    if (!input) return;
    const c = findCustomer($('#cov-customer').value);
    if (!c) return;
    c.coverage = c.coverage || {};
    c.coverage[input.dataset.cov] = input.type === 'checkbox' ? (input.checked ? 1 : 0) : Math.max(0, Number(input.value) || 0);
    save();
    const focusId = input.dataset.cov;
    renderCoverage();
    const next = document.querySelector(`[data-cov="${focusId}"]`);
    if (next) next.focus();
  });

  // ── 프로세스·화법 ────────────────────────────────────────────
  let playbookRendered = false;
  function renderPlaybook() {
    const sel = $('#tpl-customer');
    const prev = sel.value;
    sel.innerHTML = options(customerOptions(), prev, '(이름 직접 입력)');
    if (!playbookRendered) {
      $('#pb-process').innerHTML = P.PROCESS.map((s, i) => `<details ${i === 0 ? 'open' : ''}>
        <summary>${esc(s.title)}</summary><p class="muted">목표: ${esc(s.goal)}</p>
        <ol>${s.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></details>`).join('');
      $('#pb-compliance').innerHTML = P.COMPLIANCE.map(x => `<li>${esc(x)}</li>`).join('');
      $('#pb-scripts').innerHTML = P.SCRIPTS.map(s => `<details><summary>${esc(s.title)}</summary>
        <div class="script">${esc(s.body.replace(/\{이름\}/g, '○○'))}</div></details>`).join('');
      playbookRendered = true;
    }
    renderTemplates();
  }

  function renderTemplates() {
    const c = findCustomer($('#tpl-customer').value);
    const name = c ? c.name : '○○';
    $('#pb-templates').innerHTML = P.TEMPLATES.map((t, i) => `<div class="template">
      <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(t.title)}</b>
      <button class="btn small" data-copy="${i}">복사</button></div>
      <textarea id="tpl-${i}" aria-label="${esc(t.title)}">${esc(t.body.replace(/\{이름\}/g, name))}</textarea></div>`).join('');
  }

  $('#tpl-customer').addEventListener('change', renderTemplates);
  $('#pb-templates').addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const ta = $('#tpl-' + b.dataset.copy);
    try {
      await navigator.clipboard.writeText(ta.value);
    } catch (err) {
      ta.select();
      document.execCommand('copy');
    }
    toast('복사했습니다. 카톡·문자에 붙여넣으세요.');
  });

  // ── 설정·백업 ───────────────────────────────────────────────
  function renderSettings() {
    $('#goal-form').innerHTML = C.ACTIVITY_TYPES.map(t =>
      `<label>${esc(t.label)} <input type="number" min="0" name="${t.id}" value="${Number(state.goals[t.id]) || 0}"></label>`).join('');
    $('#rec-form').innerHTML = C.COVERAGE_ITEMS.filter(i => i.type === 'amount').map(i =>
      `<label>${esc(i.label)} <input type="number" min="0" step="10" name="${i.id}" value="${state.coverageRec[i.id] != null ? state.coverageRec[i.id] : i.rec}"></label>`).join('');
    $('#backup-info').textContent = `고객 ${state.customers.length}명 · 활동 ${state.activities.length}건` +
      (state.savedAt ? ` · 마지막 저장 ${new Date(state.savedAt).toLocaleString('ko-KR')}` : '') +
      (state.lastBackup ? ` · 마지막 백업 ${state.lastBackup}` : ' · 아직 백업한 적 없음');
  }

  $('#goal-form').addEventListener('change', e => {
    state.goals[e.target.name] = Math.max(0, Number(e.target.value) || 0);
    save();
    toast('목표를 저장했습니다.');
  });
  $('#rec-form').addEventListener('change', e => {
    state.coverageRec[e.target.name] = Math.max(0, Number(e.target.value) || 0);
    save();
    toast('권장 기준을 저장했습니다.');
  });

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  $('#backup-export').addEventListener('click', () => {
    state.lastBackup = today();
    save();
    download('보험영업_백업_' + today() + '.json', JSON.stringify(state, null, 2), 'application/json');
    renderSettings();
  });

  $('#backup-import').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        const err = C.validateBackup(data);
        if (err) return toast(err);
        if (!confirm(`백업(고객 ${data.customers.length}명, 활동 ${data.activities.length}건)으로 현재 데이터를 바꿀까요?`)) return;
        state = Object.assign(C.emptyState(), data, { goals: Object.assign({}, C.DEFAULT_GOALS, data.goals) });
        state.customers = state.customers.map(c => C.updateMaxStage(C.normalizeCustomer(c)));
        save();
        toast('복원했습니다.');
        render();
      } catch (ex) {
        toast('파일을 읽을 수 없습니다.');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  });

  $('#reset-all').addEventListener('click', () => {
    if (!confirm('모든 고객·활동·설정을 삭제합니다. 먼저 백업하셨나요?')) return;
    state = C.emptyState();
    save();
    toast('초기화했습니다.');
    render();
  });

  $('#sample-load').addEventListener('click', () => {
    if (state.customers.length && !confirm('현재 데이터에 예시 고객을 추가할까요?')) return;
    const t = today();
    const d = n => C.addDays(t, n);
    const samples = [
      { name: '예시 김하나', phone: '010-0000-0001', birth: '1988-' + t.slice(5, 7) + '-' + String(Math.min(Number(t.slice(8)) + 3, 28)).padStart(2, '0'), job: '간호사', source: '지인', stage: 'meeting', nextContact: d(-2), memo: '어머니 암 가족력. 실손만 있음.', coverage: { medical: 1, cancer: 1000 } },
      { name: '예시 이두리', phone: '010-0000-0002', birth: '1992-03-10', job: '회사원', source: '소개', referrer: '예시 김하나', stage: 'proposal', nextContact: t, coverage: { medical: 1, cancer: 2000, brain: 500, death: 3000 } },
      { name: '예시 박세나', phone: '010-0000-0003', birth: '1979-07-01', job: '자영업', source: '개척', stage: 'contract', premium: 120000, contractDate: C.addDays(t, -360), coverage: { medical: 1, cancer: 3000, brain: 1000, heart: 1000, death: 5000, driver: 1, liability: 1 } },
      { name: '예시 최네온', phone: '010-0000-0004', birth: '1995-11-20', job: '개발자', source: '온라인', stage: 'contact', createdAt: d(-45) },
      { name: '예시 정다섯', birth: '1983-09-05', job: '교사', source: '지인', stage: 'prospect', nextContact: d(3) },
      { name: '예시 한여섯', birth: '1990-01-15', job: '공무원', source: '소개', referrer: '예시 박세나', stage: 'contract', premium: 85000, contractDate: d(-5) },
      { name: '예시 윤일곱', source: '지인', stage: 'hold', nextContact: d(60), memo: '연초에 다시 연락' },
    ];
    samples.forEach(s => {
      const c = C.updateMaxStage(C.normalizeCustomer(Object.assign({ createdAt: d(-20) }, s)));
      if (s.stage === 'hold') c.maxStage = 'meeting';
      state.customers.push(c);
    });
    const ids = state.customers.slice(-samples.length).map(c => c.id);
    [[0, 'call', -10], [0, 'meet', -7], [0, 'consult', -5], [1, 'call', -6], [1, 'consult', -4], [1, 'proposal', -1],
      [5, 'contract', -5], [2, 'care', -3], [3, 'call', -40]].forEach(([i, type, off]) => {
      addActivity({ customerId: ids[i], type, date: d(off), memo: '예시 기록' });
    });
    for (let i = 0; i < 12; i++) addActivity({ type: 'call', date: d(-(i % 8)), memo: '예시 기록' });
    save();
    toast('예시 데이터를 넣었습니다.');
    show('dashboard');
  });

  // ── 시작 ────────────────────────────────────────────────────
  render();
})();
