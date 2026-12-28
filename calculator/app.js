(function () {
  const data = window.RATE_DATA, { FIXED, RENEW } = Calc;
  const $ = (id) => document.getElementById(id);
  const won = (n) => (n === null ? '자료 없음' : n.toLocaleString('ko-KR') + '원');
  const man = (n) => (!n ? '미가입' : n % 10000 === 0 ? n / 10000 + '억' : n % 1000 === 0 ? n / 1000 + '천만' : n.toLocaleString('ko-KR') + '만');
  const big = (n) => (n === null ? '자료 없음' : n < 10000 ? won(n) : Math.round(n / 10000).toLocaleString('ko-KR') + '만원');
  // 글자는 모두 textContent로 넣는다
  function el(tag, props, ...kids) {
    const e = Object.assign(document.createElement(tag), props || {});
    e.append(...kids.filter((k) => k !== null && k !== undefined));
    return e;
  }
  const linked = new Map(data.product.linked.map((l) => [l.target, l]));
  const pickable = data.coverages.filter((c) => !linked.has(c.id));
  const mixedSet = data.product.mixed_renewal || [];
  const COLOR = { fixed: 'var(--s-fixed)', mixed: 'var(--s-mixed)', renewal: 'var(--s-renewal)' };

  const first = data.rates[0];
  const d = {
    sex: first ? first.sex : '남', age: first ? first.insurance_age : 40,
    payYears: first ? first.pay_years : data.product.pay_years[0],
    maturity: data.product.maturities.includes(90) ? 90 : data.product.maturities[0],
    picks: Object.fromEntries(pickable.map((c) => [c.id, { amount: c.default, type: c.types.includes(FIXED) ? FIXED : RENEW }])),
  };
  let lastTotal = null, focusAge = null;

  function seg(box, items) {
    box.replaceChildren(...items.map((it) => {
      const b = el('button', { type: 'button', disabled: !!it.off, onclick: () => { it.go(); render(); } }, it.text, it.off ? el('small', {}, it.why || '자료 없음') : null);
      b.setAttribute('aria-pressed', String(!!it.on));
      if (it.label) b.setAttribute('aria-label', it.label);
      return b;
    }));
  }

  // 기본계약 자료가 있는 납입기간·만기만 고를 수 있다
  const hasRate = (more) => data.coverages.filter((c) => c.required).every((c) => Calc.options(data, { ...d, ...more }, c.id).fixed);

  function toRenewal(c, p) {
    const list = Calc.options(data, d, c.id).renewal;
    const o = list.find((x) => x.cycle === p.cycle && x.max === p.max) || list[list.length - 1] || {};
    return { amount: p.amount, type: RENEW, cycle: o.cycle, max: o.max };
  }

  function coverage(c, plan) {
    const p = d.picks[c.id], o = Calc.options(data, d, c.id), box = el('div', { className: 'cov' });
    const line = plan.lines.find((l) => l.id === c.id), price = line ? line.at(d.age) : 0;
    box.append(el('div', { className: 'top' }, el('h3', {}, c.name),
      line ? el('b', { className: price === null ? 'none' : '' }, won(price)) : el('b', { className: 'none' }, '미가입')));
    if (line && line.type === RENEW) box.append(el('p', { className: 'rise' }, '갱신 때 보험료가 오를 수 있음'));
    const types = el('div', { className: 'seg' }), steps = el('div', { className: 'seg' });
    seg(types, [
      { text: '비갱신형', label: c.name + ' 비갱신형', on: p.type === FIXED, off: !o.fixed, go: () => { d.picks[c.id] = { amount: p.amount, type: FIXED }; } },
      { text: '갱신형', label: c.name + ' 갱신형', on: p.type === RENEW, off: !o.renewal.length, go: () => { d.picks[c.id] = toRenewal(c, p); } },
    ]);
    const amounts = p.type === FIXED ? o.fixedAmounts : o.renewalAmounts(p.cycle, p.max);
    seg(steps, c.steps.map((s) => ({ text: man(s), label: c.name + ' ' + man(s), on: p.amount === s, off: s && !amounts.includes(s), go: () => { p.amount = s; } })));
    box.append(types);
    if (p.type === RENEW && o.renewal.length) {
      if (o.renewal.length > 1) {
        const cyc = el('div', { className: 'seg' });
        seg(cyc, o.renewal.map((x) => ({ text: `${x.cycle}년마다, ${x.max}세까지`, label: `${c.name} ${x.cycle}년마다 갱신`, on: x.cycle === p.cycle && x.max === p.max, go: () => { p.cycle = x.cycle; p.max = x.max; } })));
        box.append(cyc);
      } else box.append(el('p', { className: 'hint', style: 'margin:6px 0' }, `${p.cycle}년마다 갱신, 최대 ${p.max}세까지`));
    }
    box.append(steps);
    const mat = Calc.maturityOf(data, d, c.id);
    if (p.type === FIXED && mat !== d.maturity) box.append(el('p', { className: 'hint' }, `이 담보는 ${mat}세 만기입니다.`));
    for (const l of plan.lines.filter((x) => linked.has(x.id) && linked.get(x.id).source === c.id)) {
      box.append(el('p', { className: 'hint' }, `${l.name} ${man(l.amount)}이 자동으로 함께 들어갑니다: ${won(l.at(d.age))}${l.type === RENEW ? ' (갱신형)' : ''}`));
    }
    return box;
  }

  function note(box, text) { box.append(el('div', { className: 'note' }, text)); }

  function render() {
    const active = document.activeElement && document.activeElement.getAttribute('aria-label');
    seg($('sex'), ['남', '여'].map((s) => ({ text: s === '남' ? '남성' : '여성', on: d.sex === s, go: () => { d.sex = s; } })));
    seg($('pay'), data.product.pay_years.map((y) => ({ text: y + '년', on: d.payYears === y, off: !hasRate({ payYears: y }), go: () => { d.payYears = y; } })));
    seg($('mat'), data.product.maturities.map((m) => ({ text: m + '세', on: d.maturity === m, off: !hasRate({ maturity: m }), go: () => { d.maturity = m; } })));
    // 나이·성별이 바뀌면 갱신주기를 그 조건의 자료에 다시 맞춘다
    for (const c of pickable) if (d.picks[c.id].type === RENEW) d.picks[c.id] = toRenewal(c, d.picks[c.id]);

    const plan = Calc.plan(data, d), v = Calc.variants(data, d), now = plan.now;
    const free = pickable.filter((c) => c.types.includes(RENEW) && d.picks[c.id].amount);
    const kinds = new Set(free.map((c) => d.picks[c.id].type));
    const mode = kinds.size > 1 ? 'mixed' : kinds.has(RENEW) ? 'renewal' : 'fixed';

    const setGroups = (groups) => () => {
      for (const c of pickable) d.picks[c.id].amount = c.required || groups.includes(c.group) ? c.default : 0;
    };
    const only = (g) => pickable.every((c) => c.required || !d.picks[c.id].amount || g.includes(c.group)) && g.every((x) => pickable.some((c) => c.group === x && d.picks[c.id].amount));
    seg($('setGroup'), [
      { text: '진단비만', on: only(['진단비']), go: setGroups(['진단비']) },
      { text: '진단비+수술비', on: only(['진단비', '수술비']), go: setGroups(['진단비', '수술비']) },
    ]);
    const setTypes = (want) => () => { d.picks = Calc.convert(data, d, want).picks; };
    seg($('setType'), [
      { text: '전부 비갱신', on: mode === 'fixed', off: !data.rates.length, go: setTypes(() => false) },
      { text: '섞어서', on: mode === 'mixed', off: !mixedSet.length || !data.renewals.length, why: data.renewals.length ? '준비 중' : '자료 없음', go: setTypes((c) => mixedSet.includes(c.id)) },
      { text: '전부 갱신', on: mode === 'renewal', off: !data.renewals.length, go: setTypes(() => true) },
    ]);
    const stay = pickable.filter((c) => !c.types.includes(RENEW) && d.picks[c.id].amount).map((c) => c.name);
    $('setHint').textContent = stay.length && mode !== 'fixed' ? `${stay.join(', ')}은 비갱신형만 있어 그대로 둡니다.` : '';

    const groups = [...new Set(pickable.map((c) => c.group))];
    $('covs').replaceChildren(...groups.flatMap((g) => [el('p', { className: 'group' }, g), ...pickable.filter((c) => c.group === g).map((c) => coverage(c, plan))]));

    // 요약
    const row = (a, b, cls) => el('div', { className: cls || '' }, el('span', {}, a), el('b', {}, b));
    const part = (type, sum) => {
      const lost = plan.lines.some((l) => l.type === type && l.at(d.age) === null);
      return lost ? '자료 없음' : won(sum);
    };
    const hasDiscount = data.product.discounts.length > 0;
    $('sum').replaceChildren(...[row('비갱신형 합계', part(FIXED, now.fixed)), row('갱신형 합계', part(RENEW, now.renewal)),
      hasDiscount && now.total !== null ? row('할인', '-' + won(now.discount)) : null,
      row(hasDiscount ? '현재 월 보험료' : '현재 월 보험료 (할인 전)', won(now.total), 'total'),
      row('보장이 끝날 때까지 낼 돈 (예상)', big(plan.lifetime))].filter(Boolean));
    $('sumNotes').replaceChildren();
    if (now.missing.length) note($('sumNotes'), `자료가 없는 담보가 있어 합계를 내지 않았습니다: ${now.missing.join(', ')}`);
    else if (plan.lifetime === null) {
      const lost = [...new Set(plan.breaks.flatMap((a) => plan.at(a).missing))];
      note($('sumNotes'), `갱신 후 보험료 자료 없음: ${lost.join(', ')}. 그래서 끝까지 낼 돈은 계산하지 않았습니다.`);
    }

    // 아래 고정 막대
    const diff = lastTotal !== null && now.total !== null ? now.total - lastTotal : 0;
    $('barTotal').textContent = now.total === null ? '자료 없음' : won(now.total);
    $('barText').textContent = '예시 월 보험료' + (diff ? `\n직전보다 ${diff > 0 ? '+' : '-'}${won(Math.abs(diff))}` : '');
    $('barText').style.whiteSpace = 'pre-line';
    lastTotal = now.total;

    compare(v, mode);
    if (active) { const b = document.querySelector(`[aria-label="${CSS.escape(active)}"]`); if (b) b.focus({ preventScroll: true }); }
  }

  function compare(v, mode) {
    const list = [['fixed', '비갱신형', v.fixed], ['mixed', '섞은 구성', v.mixed], ['renewal', '갱신형', v.renewal]]
      .filter((x) => x[2]).map(([key, name, p]) => ({ key, name: name + (key === mode ? ' (지금)' : ''), p }));
    const notes = $('cmpNotes');
    notes.replaceChildren();
    const usable = list.filter((x) => x.p.now.total !== null);
    $('cmp').hidden = !usable.length;
    for (const x of list.filter((y) => y.p.now.total === null)) note(notes, `${x.name}: 자료 없음 (${x.p.now.missing.join(', ')})`);
    if (!usable.length) return;
    const diffs = Calc.endDiffs(usable.map((x) => x.p));
    if (diffs.length) note(notes, '구성마다 보장이 끝나는 나이가 다릅니다. ' + diffs.map((x) => `${x.name} ${[...new Set(x.ends)].map((e) => e + '세').join('/')}`).join(', '));
    if (v.fixed.now.total !== null && v.renewal.now.total !== null) {
      const c = Calc.crossover(v.fixed, v.renewal);
      if (c) note(notes, `${c}세가 되면 갱신형으로 낸 돈이 비갱신형으로 낸 돈을 따라잡습니다.`);
      else if (v.fixed.lifetime === null || v.renewal.lifetime === null) note(notes, '갱신 후 보험료 자료가 빠진 담보가 있어, 낸 돈이 뒤집히는 나이는 계산하지 않았습니다.');
    }
    $('legend').replaceChildren(...usable.map((x) => el('span', {}, key(x.key), x.name)));
    drawChart(usable);
    drawTable(usable);
  }

  function key(k) {
    const i = el('i'); i.style.borderColor = COLOR[k]; if (k === 'mixed') i.style.borderTopStyle = 'dashed';
    return i;
  }

  const status = (p, age) => {
    if (age >= p.end) return '보장 끝';
    const t = p.at(age).total;
    return t === 0 ? '납입 끝' : won(t);
  };

  function drawChart(list) {
    const W = 360, H = 230, L = 46, R = 10, T = 12, B = 28;
    const a0 = d.age, a1 = Math.max(...list.map((x) => x.p.end));
    const vals = list.map((x) => Array.from({ length: x.p.end - a0 }, (_, i) => x.p.at(a0 + i).total));
    const max = Math.max(1, ...vals.flat().filter((n) => n !== null));
    const unit = 10 ** Math.floor(Math.log10(max)), step = [0.5, 1, 2, 2.5, 5].map((k) => k * unit).find((s) => max / s <= 4) || unit * 5;
    const top = Math.ceil(max / step) * step;
    const x = (a) => L + (a - a0) / (a1 - a0) * (W - L - R), y = (n) => T + (1 - n / top) * (H - T - B);
    const NS = 'http://www.w3.org/2000/svg';
    const s = (tag, at, text) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); if (text !== undefined) e.textContent = text; return e; };
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, tabindex: 0, role: 'img', 'aria-label': '나이별 월 보험료 그래프. 좌우 화살표로 나이를 옮길 수 있고, 같은 값이 아래 표에 있습니다.' });
    for (let n = 0; n <= top + 1e-6; n += step) {
      svg.append(s('line', { x1: L, x2: W - R, y1: y(n), y2: y(n), stroke: n ? '#e6e9f3' : '#8b93a8' }),
        s('text', { x: L - 6, y: y(n) + 4, 'text-anchor': 'end' }, n >= 10000 ? n / 10000 + '만' : n.toLocaleString('ko-KR')));
    }
    for (let a = Math.ceil(a0 / 10) * 10; a <= a1; a += 10) svg.append(s('text', { x: Math.min(x(a), W - R - 10), y: H - 8, 'text-anchor': 'middle' }, a + '세'));
    list.forEach((it, i) => {
      let path = '', prev = null;
      vals[i].forEach((n, k) => { // 자료 없는 구간은 잇지 않고 비운다
        if (n !== null) path += (prev === null ? `M${x(a0 + k)} ${y(n)}` : n !== prev ? `V${y(n)}` : '') + `H${x(a0 + k + 1)}`;
        prev = n;
      });
      const line = s('path', { d: path, fill: 'none', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'data-series': it.key });
      line.style.stroke = COLOR[it.key];
      if (it.key === 'mixed') line.setAttribute('stroke-dasharray', '6 4');
      svg.append(line);
    });
    const hair = s('line', { y1: T, y2: H - B, stroke: '#131a33', 'stroke-width': 1 });
    svg.append(hair);
    const show = (a) => {
      focusAge = Math.max(a0, Math.min(a1 - 1, a));
      hair.setAttribute('x1', x(focusAge)); hair.setAttribute('x2', x(focusAge));
      $('read').replaceChildren(el('strong', {}, `${focusAge}세에 내는 월 보험료`), ...list.map((it) => el('div', {}, el('span', {}, key(it.key), it.name), el('b', {}, status(it.p, focusAge)))));
    };
    const move = (e) => { const r = svg.getBoundingClientRect(); show(Math.round(a0 + ((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (a1 - a0))); };
    svg.onpointermove = move; svg.onpointerdown = move;
    svg.onkeydown = (e) => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (k) { e.preventDefault(); show(focusAge + k); } };
    $('chart').replaceChildren(svg);
    show(focusAge === null ? a0 : focusAge);
  }

  function drawTable(list) {
    const end = Math.max(...list.map((x) => x.p.end));
    const ages = [...new Set([d.age, 60, 70, 80, ...list.flatMap((x) => x.p.breaks)])].filter((a) => a >= d.age && a <= end).sort((a, b) => a - b);
    $('table').replaceChildren(
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, '나이'), ...list.map((x) => el('th', { scope: 'col' }, x.name)))),
      el('tbody', {}, ...ages.map((a) => el('tr', {}, el('th', { scope: 'row' }, a === d.age ? '지금' : a + '세'),
        ...list.map((x) => el('td', {}, status(x.p, a), a === d.age ? null : el('small', {}, big(x.p.paidBefore(a)))))))));
  }

  // 보험나이 직접 입력(1~2자리) 또는 생년월일 6자리. 생년월일은 저장하지 않는다
  $('age').value = d.age;
  $('age').oninput = () => {
    const s = $('age').value.replace(/\D/g, '');
    let age = null, text = '';
    if (s.length === 6) {
      const today = Core.toISODate(new Date()), yy = Number(s.slice(0, 2));
      const iso = `${yy > Number(today.slice(2, 4)) ? 19 : 20}${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4)}`;
      const born = Core.parseDate(iso);
      age = born && Core.toISODate(born) === iso ? Core.insuranceAge(iso, today) : null;
      text = age === null ? '생년월일을 다시 확인해 주세요.' : `보험나이 ${age}세로 계산합니다.`;
    } else if (s.length && s.length <= 2) age = Number(s);
    else if (s) text = '예: 45 또는 810315';
    $('ageHint').textContent = text;
    if (age !== null && age !== d.age) { d.age = age; focusAge = null; lastTotal = null; render(); }
  };

  $('test').hidden = !data.product.band; $('test').textContent = data.product.band || '';
  $('note').hidden = !data.product.note; $('note').textContent = data.product.note || '';
  $('empty').hidden = data.rates.length + data.renewals.length > 0;
  $('month').textContent = data.base_month ? `기준: ${data.base_month.replace('-', '년 ')}월` : '';
  render();
})();
