// 보험료 계산 (화면과 테스트가 함께 씀)
// 원칙: 표에 있는 값만 쓴다. 없으면 null("자료 없음")이고, 추정·비례·인상률 계산은 하지 않는다.
(function (root) {
  const FIXED = '비갱신', RENEW = '갱신';

  const fixedRows = (data, d, id) => data.rates.filter((r) => r.coverage_id === id && r.sex === d.sex &&
    r.insurance_age === d.age && r.pay_years === d.payYears && r.coverage_maturity === maturityOf(data, d, id));
  const renewalRows = (data, d, id) => data.renewals.filter((r) => r.coverage_id === id && r.sex === d.sex && r.entry_age === d.age);

  // 담보별 만기 (예: 계약 90세여도 질병 후유장해는 80세)
  function maturityOf(data, d, id) {
    const o = data.product.maturity_overrides.find((x) => x.coverage === id && x.contract === d.maturity);
    return o ? o.use : d.maturity;
  }

  // 이 나이·성별·기간에서 자료가 있는 선택지
  function options(data, d, id) {
    const seen = new Map();
    const renew = renewalRows(data, d, id).filter((r) => r.renewal_no === 0);
    for (const r of renew) {
      seen.set(r.renewal_cycle_years + '/' + r.max_renewal_age, { cycle: r.renewal_cycle_years, max: r.max_renewal_age });
    }
    const fixed = fixedRows(data, d, id);
    return {
      fixed: fixed.length > 0,
      fixedAmounts: fixed.map((r) => r.amount_manwon),
      renewal: [...seen.values()].sort((a, b) => a.cycle - b.cycle || a.max - b.max),
      renewalAmounts: (cycle, max) => renew.filter((r) => r.renewal_cycle_years === cycle && r.max_renewal_age === max).map((r) => r.amount_manwon),
    };
  }

  function makeLine(data, d, cov, pick) {
    const line = { id: cov.id, name: cov.name, group: cov.group, type: pick.type, amount: pick.amount };
    if (pick.type === FIXED) {
      const row = fixedRows(data, d, cov.id).find((r) => r.amount_manwon === pick.amount);
      const premium = row ? row.monthly_premium : null;
      line.end = maturityOf(data, d, cov.id);
      line.payEnd = Math.min(d.age + d.payYears, line.end);
      line.breaks = [d.age, line.payEnd, line.end];
      line.at = (age) => (age >= d.age && age < line.payEnd ? premium : 0);
    } else {
      line.cycle = pick.cycle || null;
      line.end = pick.max || null;
      const rows = renewalRows(data, d, cov.id).filter((r) => r.amount_manwon === pick.amount &&
        r.renewal_cycle_years === pick.cycle && r.max_renewal_age === pick.max);
      const round = (age) => Math.floor((age - d.age) / pick.cycle);
      line.breaks = [d.age];
      if (line.cycle && line.end) {
        for (let a = d.age + line.cycle; a < line.end; a += line.cycle) line.breaks.push(a);
        line.breaks.push(line.end);
      }
      line.at = (age) => {
        if (!line.cycle || !line.end) return null;
        if (age < d.age || age >= line.end) return 0;
        const row = rows.find((r) => r.renewal_no === round(age));
        return row ? row.monthly_premium : null;
      };
    }
    return line;
  }

  // 연동 담보(유사암)는 고객이 고르지 않고 암을 따라간다
  function linkedPick(data, d, link) {
    const src = d.picks[link.source];
    if (!src || !src.amount) return null;
    const amount = Math.round(src.amount * link.ratio);
    if (src.type === FIXED) return { amount, type: FIXED };
    const rule = link.when_renewal;
    if (!rule) return { amount, type: RENEW }; // 규칙 미확인 → 자료 없음
    if (rule.type === FIXED) return { amount, type: FIXED };
    if (rule.cycle === 'same') return { amount, type: RENEW, cycle: src.cycle, max: src.max };
    return { amount, type: RENEW, cycle: rule.cycle, max: rule.max };
  }

  function plan(data, d) {
    const lines = [];
    for (const cov of data.coverages) {
      const link = data.product.linked.find((l) => l.target === cov.id);
      const pick = link ? linkedPick(data, d, link) : d.picks[cov.id];
      if (pick && pick.amount) lines.push(makeLine(data, d, cov, pick));
      else if (cov.required) lines.push(makeLine(data, d, cov, { amount: null, type: FIXED }));
    }
    const breaks = [...new Set(lines.flatMap((l) => l.breaks))].sort((a, b) => a - b);
    const end = Math.max(d.age, ...lines.map((l) => l.end || 0));
    const firstChange = breaks.find((b) => b > d.age) || end;

    function at(age) {
      const sum = { [FIXED]: 0, [RENEW]: 0 }, missing = [];
      for (const l of lines) {
        const v = l.at(age);
        if (v === null) missing.push(l.name); else sum[l.type] += v;
      }
      const res = { age, fixed: sum[FIXED], renewal: sum[RENEW], before: null, discount: 0, total: null, missing };
      if (missing.length) return res;
      res.before = res.fixed + res.renewal;
      // 갱신·납입 완료 뒤에도 할인되는지 확인된 것만(always) 계속 적용
      const on = (when) => when === 'always' || age < firstChange;
      const P = data.product;
      for (const x of P.discounts) {
        if (!on(x.applies)) continue;
        res.discount += Math.floor(Math.max(0, res.before - x.over) * x.rate / x.round_unit + 1e-9) * x.round_unit;
      }
      res.total = res.before - res.discount;
      if (P.total_round_unit) res.total = Math.floor(res.total / P.total_round_unit) * P.total_round_unit; // 합계 끝자리 절사
      if (P.min_premium && res.before > 0 && on(P.min_premium_applies)) res.total = Math.max(P.min_premium, res.total);
      return res;
    }

    // 가입부터 그 나이가 되기 전까지 낸 돈. 한 해라도 자료가 없으면 null
    function paidBefore(age) {
      let sum = 0;
      for (let a = d.age; a < Math.min(age, end); a++) {
        const t = at(a).total;
        if (t === null) return null;
        sum += t * 12;
      }
      return sum;
    }
    return { design: d, lines, breaks, end, at, now: at(d.age), paidBefore, lifetime: lines.some((l) => !l.end) ? null : paidBefore(end) };
  }

  // 같은 담보·금액을 비갱신 / 섞어서 / 갱신으로 바꾼 구성. 섞을 담보가 정해지지 않았으면 mixed는 null
  function convert(data, d, wantRenewal) {
    const picks = {};
    for (const cov of data.coverages) {
      const p = d.picks[cov.id];
      if (!p) continue;
      const type = wantRenewal(cov) && cov.types.includes(RENEW) ? RENEW : cov.types.includes(FIXED) ? FIXED : RENEW;
      if (type === FIXED) picks[cov.id] = { amount: p.amount, type };
      else {
        const list = options(data, d, cov.id).renewal;
        const keep = list.find((o) => o.cycle === p.cycle && o.max === p.max);
        picks[cov.id] = { amount: p.amount, type, ...(keep || list[list.length - 1] || {}) };
      }
    }
    return { ...d, picks };
  }

  const isMixed = (p) => new Set(p.lines.filter((l) => !isFixedOnly(p, l)).map((l) => l.type)).size > 1;
  const isFixedOnly = (p, l) => p.fixedOnly && p.fixedOnly.has(l.id);

  function variants(data, d) {
    const current = plan(data, d);
    current.fixedOnly = new Set(data.coverages.filter((c) => !c.types.includes(RENEW)).map((c) => c.id));
    const set = data.product.mixed_renewal || [];
    return {
      fixed: plan(data, convert(data, d, () => false)),
      renewal: plan(data, convert(data, d, () => true)),
      mixed: isMixed(current) ? current : set.length ? plan(data, convert(data, d, (c) => set.includes(c.id))) : null,
      mixedIsCurrent: isMixed(current),
    };
  }

  // 구성마다 보장이 끝나는 나이가 다른 담보
  function endDiffs(plans) {
    const ids = [...new Set(plans.flatMap((p) => p.lines.map((l) => l.id)))];
    return ids.map((id) => {
      const ls = plans.map((p) => p.lines.find((l) => l.id === id)).filter(Boolean);
      return { id, name: ls[0].name, ends: ls.map((l) => l.end) };
    }).filter((x) => new Set(x.ends).size > 1);
  }

  // 갱신형 누적 납입액이 비갱신형을 따라잡는 나이. 보장이 같이 살아 있는 동안만 비교한다
  function crossover(a, b) {
    if (a.lifetime === null || b.lifetime === null) return null;
    const start = a.design.age;
    const stop = Math.min(a.end, b.end, ...endDiffs([a, b]).flatMap((x) => x.ends));
    if (b.paidBefore(start + 1) >= a.paidBefore(start + 1)) return null;
    for (let age = start + 2; age <= stop; age++) if (b.paidBefore(age) >= a.paidBefore(age)) return age;
    return null;
  }

  const Calc = { FIXED, RENEW, options, plan, convert, variants, endDiffs, crossover, maturityOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
  else root.Calc = Calc;
})(typeof window !== 'undefined' ? window : globalThis);
