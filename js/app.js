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
      return Object.assign(C.emptyState(), data, { goals: Object.assign({}, C.DEFAULT_GOALS, data.goals),
        growth: Object.assign({ target: 10, rates: {} }, data.growth), contents: data.contents || [] });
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
    ({ dashboard: renderDashboard, customers: renderCustomers, growth: renderGrowth, activities: renderActivities,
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
    const icon = { newLead: '🔔', followup: '📞', birthday: '🎂', ageChange: '⏰', anniversary: '📅', stale: '💤' };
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

    const segs = C.segments(custs, today());
    $('#dash-segments').innerHTML = segs.length
      ? '<tr><th>나이대</th><th>성별</th><th class="num">고객</th><th>상담 니즈</th></tr>' + segs.map(g =>
        `<tr><td>${esc(g.band)}</td><td>${esc(g.gender)}</td><td class="num">${g.n}</td><td>${esc(Object.entries(g.needs)
          .sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + v).join(', ') || '-')}</td></tr>`).join('')
      : '<tr><td class="empty">고객을 등록하면 보입니다.</td></tr>';
    $('#dash-segments-note').textContent = '고객 태그에 ' + C.NEEDS.join(', ') + ' 중 해당하는 것을 넣으세요. 한 칸이 10명 미만이면 경향으로 보지 마세요.';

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


  // ── 고객유치 ────────────────────────────────────────────────
  const statusLabel = id => (C.CONTENT_STATUS.find(s => s.id === id) || {}).label || id;
  const gf = $('#gr-content-form');
  gf.elements.channel.innerHTML = options(C.CHANNELS.map(c => ({ value: c, label: c })), C.CHANNELS[0]);
  gf.elements.status.innerHTML = options(C.CONTENT_STATUS.map(s => ({ value: s.id, label: s.label })), 'idea');
  $('#gr-idea-list').innerHTML = P.CONTENT_IDEAS.map(i => `<option value="${esc(i.topic)}">`).join('');
  $('#gr-ideas').innerHTML = P.CONTENT_IDEAS.map((i, n) =>
    `<li><a href="#" data-idea="${n}">${esc(i.topic)}</a> <span class="muted">· ${esc(i.target)} · ${esc(i.channel)}</span></li>`).join('');
  $('#gr-sns-compliance').innerHTML = P.SNS_COMPLIANCE.map(x => `<li>${esc(x)}</li>`).join('');
  $('#gr-routine').innerHTML = '<tr><th>요일</th><th>할 일</th></tr>' +
    P.WEEKLY_ROUTINE.map(r => `<tr><td>${esc(r.day)}</td><td>${esc(r.task)}</td></tr>`).join('');

  function growthPlan() {
    const g = state.growth;
    const { rates, origin } = C.ratesFromFunnel(state.customers, g.rates);
    return { plan: C.reversePlan(g.target, rates), rates, origin };
  }

  function renderGrowth() {
    const month = thisMonth();
    const g = state.growth;
    if (document.activeElement !== $('#gr-target')) $('#gr-target').value = g.target;

    // ① 목표 역산
    const { plan, origin } = growthPlan();
    const actual = C.monthActuals(state.customers, state.activities, month);
    const t = new Date();
    const pace = t.getDate() / new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    const actualLabel = { prospect: '새 명단', contact: '전화·만남', meeting: '보장상담', proposal: '설계제안', contract: '계약' };
    $('#gr-plan').innerHTML = '<tr><th>단계</th><th class="num">월 필요</th><th class="num">주 필요</th><th class="num">이번 달 실적</th><th>전환율 (이전 단계 대비)</th></tr>' +
      plan.map(r => {
        const expected = Math.round(r.month * pace);
        const a = actual[r.id];
        const cls = a >= expected ? 'gap-ok' : 'gap-bad';
        const rateCell = r.rate == null ? '-' :
          `<input type="number" min="1" max="100" data-rate="${r.id}" value="${r.rate}" style="width:60px">% <span class="muted">${esc(origin[r.id])}</span>`;
        return `<tr><td>${esc(r.label)}</td><td class="num"><b>${r.month}</b></td><td class="num">${r.week}</td>
          <td class="num"><span class="${cls}" title="오늘까지 기대치 ${expected}">${a}</span> <span class="muted">${esc(actualLabel[r.id])}</span></td><td>${rateCell}</td></tr>`;
      }).join('');
    $('#gr-plan-note').textContent = '빨간 숫자는 오늘까지 있어야 할 양보다 적은 단계입니다. 전환율 "시작값"은 출발점일 뿐이니, ' +
      '고객을 단계별로 꾸준히 옮겨 기록하면 5명 이상 쌓인 단계부터 내 실제 전환율로 바뀝니다. ' +
      '계약이 모자라면 대개 맨 위(새 명단·상담 약속)가 모자랍니다.';

    // ② 소개 엔진
    const st = C.referralStats(state.customers, state.activities, month);
    $('#gr-ref-stats').innerHTML = `이번 달 소개 요청 <b>${st.asks}</b>번 → 소개받음 <b>${st.received}</b>명` +
      (st.yieldPct != null ? ` (요청 대비 ${st.yieldPct}%)` : '') + ` · 청구 도움 ${st.claims}건 · 소개로 들어온 새 고객 ${st.newFromReferral}명`;
    const cands = C.referralCandidates(state.customers, state.activities, today());
    $('#gr-ref-list').innerHTML = cands.length
      ? cands.map(c => `<li><span aria-hidden="true">${c.kind === 'afterClaim' ? '💰' : '✍️'}</span>
          <span class="who" data-open="${esc(c.customerId)}">${esc(c.name)}</span>
          <span class="muted" style="flex:1">${esc(c.text)}</span>
          <button class="btn small" data-ref-copy="${esc(c.customerId)}" data-kind="${c.kind}">화법 복사</button>
          <button class="btn small primary" data-ref-ask="${esc(c.customerId)}">요청함</button></li>`).join('')
      : '<li class="empty">지금 부탁할 고객이 없습니다. 보험금 청구를 도우면 <b>활동기록 → 청구지원</b>으로 남기세요. 30일 동안 이 목록에 뜹니다.</li>';
    $('#gr-referrers').innerHTML = st.topReferrers.length
      ? '<tr><th>소개자</th><th class="num">소개</th><th class="num">계약</th><th class="num">월보험료</th><th></th></tr>' +
        st.topReferrers.map(r => {
          const c = state.customers.find(x => x.name === r.name);
          return `<tr><td>${esc(r.name)}</td><td class="num">${r.referred}</td><td class="num">${r.contracts}</td><td class="num">${won(r.premium)}</td>
            <td>${c ? `<button class="btn small" data-thanks="${esc(c.id)}">감사 멘트 복사</button>` : ''}</td></tr>`;
        }).join('')
      : '<tr><td class="empty">고객을 등록할 때 "소개자"를 적으면 여기에 모입니다.</td></tr>';

    // ③ 콘텐츠
    const cs = C.contentStats(state.contents, state.customers, month);
    $('#gr-content-stats').innerHTML = `이번 달: ` + C.CONTENT_STATUS.map(s => `${s.label} ${cs.byStatus[s.id]}`).join(' · ') +
      ` &nbsp;|&nbsp; 블로그·SNS·카톡채널로 들어온 고객: 이번 달 <b>${cs.leadsThisMonth}</b>명, 누적 ${cs.leadsTotal}명 중 계약 ${cs.contractsTotal}명` +
      (cs.blocked ? ` &nbsp;|&nbsp; <span class="gap-bad">심의번호 없이 게시 단계인 글 ${cs.blocked}개</span>` : '');
    const list = state.contents.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    $('#gr-contents').innerHTML = list.length
      ? '<tr><th>날짜</th><th>채널</th><th>주제</th><th>상태</th><th>심의번호</th><th></th></tr>' + list.map(x => {
        const issues = C.contentIssues(x);
        return `<tr><td>${esc(x.date)}</td><td>${esc(x.channel)}</td>
          <td>${esc(x.topic)}${x.target ? ` <span class="muted">· ${esc(x.target)}</span>` : ''}${issues.map(m => `<div class="issue">⚠ ${esc(m)}</div>`).join('')}</td>
          <td><select data-cstatus="${esc(x.id)}" aria-label="상태">${options(C.CONTENT_STATUS.map(s => ({ value: s.id, label: s.label })), x.status)}</select></td>
          <td><input data-creview="${esc(x.id)}" value="${esc(x.reviewNo)}" placeholder="${x.hasContact ? '필요' : '선택'}" style="width:120px" aria-label="심의번호"></td>
          <td><button class="btn small danger" data-cdel="${esc(x.id)}">삭제</button></td></tr>`;
      }).join('')
      : '<tr><td class="empty">아직 계획한 글이 없습니다. 주 2개(블로그 1 + 숏폼 1)부터 시작하세요.</td></tr>';
  }

  $('#gr-target').addEventListener('change', e => {
    state.growth.target = Math.max(1, Math.min(100, Number(e.target.value) || 10));
    save();
    renderGrowth();
  });
  $('#gr-rates-reset').addEventListener('click', () => {
    state.growth.rates = {};
    save();
    toast('전환율을 내 데이터(없으면 시작값)로 되돌렸습니다.');
    renderGrowth();
  });
  $('#gr-apply-goals').addEventListener('click', () => {
    const { plan } = growthPlan();
    const n = Object.fromEntries(plan.map(r => [r.id, r.month]));
    if (!confirm(`월 활동 목표를 바꿀까요?\n전화·문자 ${n.contact}, 보장상담 ${n.meeting}, 설계제안 ${n.proposal}, 계약 ${n.contract}, 소개요청 ${Math.max(state.goals.ask || 0, n.contract * 2)}`)) return;
    Object.assign(state.goals, { call: n.contact, consult: n.meeting, proposal: n.proposal, contract: n.contract,
      ask: Math.max(state.goals.ask || 0, n.contract * 2) });
    save();
    toast('월 활동 목표에 반영했습니다. 대시보드에서 페이스를 확인하세요.');
  });

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); } catch (err) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast('복사했습니다. 카톡·문자에 붙여넣으세요.');
  }

  $('#view-growth').addEventListener('change', e => {
    const rate = e.target.closest('[data-rate]');
    if (rate) {
      const v = Number(rate.value);
      if (v > 0 && v <= 100) state.growth.rates[rate.dataset.rate] = v; else delete state.growth.rates[rate.dataset.rate];
      save(); return renderGrowth();
    }
    const st = e.target.closest('[data-cstatus]');
    const rv = e.target.closest('[data-creview]');
    if (st || rv) {
      const x = state.contents.find(k => k.id === (st || rv).dataset[st ? 'cstatus' : 'creview']);
      if (!x) return;
      if (st) x.status = st.value; else x.reviewNo = rv.value.trim();
      save(); renderGrowth();
    }
  });

  $('#view-growth').addEventListener('click', e => {
    const open = e.target.closest('[data-open]');
    if (open) return openCustomer(open.dataset.open);
    const idea = e.target.closest('[data-idea]');
    if (idea) {
      e.preventDefault();
      const i = P.CONTENT_IDEAS[Number(idea.dataset.idea)];
      gf.elements.topic.value = i.topic; gf.elements.target.value = i.target; gf.elements.channel.value = i.channel;
      if (!gf.elements.date.value) gf.elements.date.value = today();
      gf.elements.topic.focus();
      return;
    }
    const copy = e.target.closest('[data-ref-copy]');
    if (copy) {
      const c = findCustomer(copy.dataset.refCopy);
      return copyText(P.REFERRAL_SCRIPTS[copy.dataset.kind].replace(/\{이름\}/g, c ? c.name : '○○'));
    }
    const thanks = e.target.closest('[data-thanks]');
    if (thanks) {
      const c = findCustomer(thanks.dataset.thanks);
      return copyText(P.REFERRAL_SCRIPTS.thanksReferrer.replace(/\{이름\}/g, c ? c.name : '○○'));
    }
    const ask = e.target.closest('[data-ref-ask]');
    if (ask) {
      const c = findCustomer(ask.dataset.refAsk);
      const memo = prompt(`${c ? c.name : ''}님께 소개를 요청했습니다. 받은 이름·반응을 메모하세요 (비워도 됨)`, '');
      if (memo === null) return;
      addActivity({ type: 'ask', customerId: ask.dataset.refAsk, memo: memo.trim() });
      toast('소개 요청을 기록했습니다. 소개받은 분은 고객 추가 때 소개자를 꼭 적으세요.');
      return renderGrowth();
    }
    const del = e.target.closest('[data-cdel]');
    if (del && confirm('이 콘텐츠 계획을 삭제할까요?')) {
      state.contents = state.contents.filter(k => k.id !== del.dataset.cdel);
      save(); renderGrowth();
    }
  });

  gf.addEventListener('submit', e => {
    e.preventDefault();
    const x = C.normalizeContent({
      date: gf.elements.date.value, channel: gf.elements.channel.value, topic: gf.elements.topic.value,
      target: gf.elements.target.value.trim(), status: gf.elements.status.value,
      hasContact: gf.elements.hasContact.checked, reviewNo: gf.elements.reviewNo.value,
    });
    if (!x.topic) return toast('주제를 적어 주세요.');
    state.contents.push(x);
    save();
    gf.elements.topic.value = ''; gf.elements.target.value = ''; gf.elements.reviewNo.value = '';
    const issues = C.contentIssues(x);
    toast(issues.length ? '추가했습니다. ⚠ 준법 확인이 필요합니다.' : '추가했습니다.');
    renderGrowth();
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
        state = Object.assign(C.emptyState(), data, { goals: Object.assign({}, C.DEFAULT_GOALS, data.goals),
          growth: Object.assign({ target: 10, rates: {} }, data.growth), contents: data.contents || [] });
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
      { name: '예시 오여덟', source: '블로그', stage: 'prospect', createdAt: t, memo: '블로그 "청구 서류" 글 보고 문의' },
    ];
    samples.forEach(s => {
      const c = C.updateMaxStage(C.normalizeCustomer(Object.assign({ createdAt: d(-20) }, s)));
      if (s.stage === 'hold') c.maxStage = 'meeting';
      state.customers.push(c);
    });
    const ids = state.customers.slice(-samples.length).map(c => c.id);
    [[0, 'call', -10], [0, 'meet', -7], [0, 'consult', -5], [1, 'call', -6], [1, 'consult', -4], [1, 'proposal', -1],
      [5, 'contract', -5], [2, 'care', -3], [2, 'claim', -4], [3, 'call', -40]].forEach(([i, type, off]) => {
      addActivity({ customerId: ids[i], type, date: d(off), memo: '예시 기록' });
    });
    for (let i = 0; i < 12; i++) addActivity({ type: 'call', date: d(-(i % 8)), memo: '예시 기록' });
    state.contents.push(
      C.normalizeContent({ date: d(-3), channel: '네이버 블로그', topic: P.CONTENT_IDEAS[0].topic, target: '전 연령', status: 'posted', hasContact: true, reviewNo: '예시-심의-001' }),
      C.normalizeContent({ date: d(2), channel: '인스타그램', topic: P.CONTENT_IDEAS[2].topic, target: '30~50대', status: 'approved', hasContact: true }));
    save();
    toast('예시 데이터를 넣었습니다.');
    show('dashboard');
  });

  // ── 시작 ────────────────────────────────────────────────────
  render();
})();
