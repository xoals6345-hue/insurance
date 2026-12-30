/* 보험영업 업무도우미 - 화면 */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let S = null; // 서버 상태

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function api(path, method, body) {
    const res = await fetch(path, {
      method: method || 'GET',
      headers: Object.assign({ 'X-Workbench': '1' }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '요청 실패 (' + res.status + ')');
    return data;
  }

  async function guard(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { toast(e.message); console.error(e); } finally { if (btn) btn.disabled = false; }
  }

  function fileToPayload(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve({ name: file.name, base64: String(r.result).split(',')[1] || '' });
      r.onerror = () => reject(new Error(file.name + ' 파일을 읽지 못했습니다.'));
      r.readAsDataURL(file);
    });
  }

  const opts = (list, sel, empty) => (empty != null ? `<option value="">${esc(empty)}</option>` : '') +
    list.map(o => `<option value="${esc(o.value)}"${o.value === sel ? ' selected' : ''}>${esc(o.label)}</option>`).join('');

  // ── 탭 ──────────────────────────────────────────────────────
  function show(view) {
    document.querySelectorAll('nav.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.view === view)));
    document.querySelectorAll('section.view').forEach(s => { s.hidden = s.id !== 'view-' + view; });
    if (view === 'customers') renderCustomers();
    if (view === 'message') renderLog();
    history.replaceState(null, '', '#' + view);
  }
  document.querySelectorAll('nav.tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));

  async function refresh() {
    S = await api('/api/state');
    renderOrganize();
    renderPresets();
    renderTemplates();
    renderSettings();
  }

  // ════════════════════ ① 파일 정리 ════════════════════
  let orgFiles = [];
  let lastResult = null;

  function renderOrganize() {
    const sel = $('#org-rule').value;
    $('#org-rule').innerHTML = opts(S.rules.map(r => ({ value: r.id, label: r.name + (r.input === 'pdf' ? '  [PDF]' : '  [엑셀]') })), sel || (S.rules[0] || {}).id);
    showRuleDesc();
    const fsel = $('#org-form').value;
    $('#org-form').innerHTML = opts(S.formTemplates.map(n => ({ value: n, label: n })), fsel, '(새 엑셀로 만들기)');
    $('#form-list').innerHTML = S.formTemplates.length
      ? S.formTemplates.map(n => `<li><span class="grow">📄 ${esc(n)}</span>
          <button class="btn small" data-headers="${esc(n)}">제목 행 보기</button>
          <button class="btn small danger" data-delform="${esc(n)}">삭제</button></li>`).join('')
      : '<li class="muted">등록된 양식이 없습니다.</li>';
    if (!$('#rule-editor').open || !$('#rule-json').dataset.dirty) loadRuleEditor();
  }

  function showRuleDesc() {
    const r = S.rules.find(x => x.id === $('#org-rule').value);
    $('#org-rule-desc').textContent = r ? (r.description || '') : '';
  }
  $('#org-rule').addEventListener('change', showRuleDesc);

  function renderFileList() {
    $('#org-filelist').innerHTML = orgFiles.map((f, i) => `<li><span class="grow">${f.name.toLowerCase().endsWith('.pdf') ? '📕' : '📗'} ${esc(f.name)}</span>
      <span class="muted">${Math.round(f.size / 1024)}KB</span><button class="btn small" data-rmfile="${i}" aria-label="빼기">빼기</button></li>`).join('');
  }

  function addFiles(list) {
    Array.from(list).forEach(f => {
      if (!/\.(pdf|xlsx|xlsm)$/i.test(f.name)) { toast(f.name + ': PDF·xlsx 파일만 넣을 수 있습니다.'); return; }
      orgFiles.push(f);
    });
    renderFileList();
  }

  const drop = $('#org-drop');
  drop.addEventListener('click', () => $('#org-files').click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#org-files').click(); } });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('#org-files').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('#org-filelist').addEventListener('click', e => {
    const b = e.target.closest('[data-rmfile]');
    if (b) { orgFiles.splice(Number(b.dataset.rmfile), 1); renderFileList(); }
  });
  $('#org-clear').addEventListener('click', () => { orgFiles = []; renderFileList(); });

  async function runOrganize(rule, btn) {
    if (!orgFiles.length) return toast('먼저 파일을 넣어 주세요.');
    await guard(btn, async () => {
      const files = await Promise.all(orgFiles.map(fileToPayload));
      const body = { files, formTemplate: $('#org-form').value || undefined };
      if (rule) body.rule = rule; else body.ruleId = $('#org-rule').value;
      const r = await api('/api/organize', 'POST', body);
      lastResult = r;
      $('#org-result-card').hidden = false;
      $('#org-result-title').textContent = `정리 결과 — ${r.total}줄`;
      $('#org-warnings').innerHTML = r.warnings.length ? `<div class="warn-box">${esc(r.warnings.join('\n'))}</div>` : '';
      $('#org-table').innerHTML = `<tr>${r.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr>` +
        (r.rows.length ? r.rows.map(row => `<tr>${row.map(v => `<td class="${typeof v === 'number' ? 'num' : ''}">${esc(typeof v === 'number' ? v.toLocaleString('ko-KR') : v)}</td>`).join('')}</tr>`).join('')
          : `<tr><td colspan="${r.headers.length}" class="empty">결과가 없습니다. 원문 보기로 파일 모양을 확인하세요.</td></tr>`) +
        (r.total > r.rows.length ? `<tr><td colspan="${r.headers.length}" class="muted">… 화면에는 ${r.rows.length}줄까지만 표시 (엑셀에는 전체)</td></tr>` : '');
      $('#org-download').href = '/api/outputs/' + encodeURIComponent(r.outputId);
      $('#org-to-customers').hidden = !r.headers.includes('이름');
      $('#org-result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast('정리했습니다.');
    });
  }
  $('#org-run').addEventListener('click', e => runOrganize(null, e.currentTarget));

  $('#org-raw').addEventListener('click', e => {
    if (!orgFiles.length) return toast('먼저 파일을 넣어 주세요.');
    guard(e.currentTarget, async () => {
      const files = await Promise.all(orgFiles.map(fileToPayload));
      const r = await api('/api/extract', 'POST', { files });
      $('#org-raw-card').hidden = false;
      $('#org-raw-body').innerHTML = r.files.map(f => `<h3 style="margin-top:12px">${esc(f.name)}</h3>` + (f.type === 'pdf'
        ? `<div class="raw-lines">${f.lines.map((l, i) => `<span class="muted">${String(i + 1).padStart(3)}</span>  ${esc(l)}`).join('\n')}</div>`
        : f.sheets.map(s => `<p class="muted">시트: ${esc(s.name)} (처음 60행)</p><div class="table-wrap result-table"><table>${s.rows.map((row, i) => `<tr><th>${i + 1}</th>${row.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table></div>`).join(''))).join('');
      $('#org-raw-card').scrollIntoView({ behavior: 'smooth' });
    });
  });

  $('#org-to-customers').addEventListener('click', e => {
    if (!lastResult) return;
    guard(e.currentTarget, async () => {
      const r = await api('/api/customers/import', 'POST', { rows: lastResult.objects, mode: 'merge' });
      toast(`고객 ${r.added}명 추가, ${r.updated}명 갱신 (총 ${r.total}명)`);
      S.customerCount = r.total;
    });
  });

  // 양식 파일
  $('#form-upload').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    guard(null, async () => {
      const r = await api('/api/form-templates', 'POST', { file: await fileToPayload(f) });
      toast(r.name + ' 양식을 등록했습니다.');
      await refresh();
      $('#org-form').value = r.name;
    }).finally(() => { e.target.value = ''; });
  });
  $('#form-list').addEventListener('click', e => {
    const h = e.target.closest('[data-headers]');
    if (h) {
      const row = prompt('제목(열 이름)이 있는 행 번호를 입력하세요', '1');
      if (!row) return;
      guard(null, async () => {
        const r = await api('/api/form-templates/headers', 'POST', { name: h.dataset.headers, headerRow: Number(row) });
        $('#form-headers').innerHTML = `<p>"${esc(h.dataset.headers)}" ${esc(r.sheet)} 시트 ${esc(row)}행 제목: <b>${r.headers.map(esc).join(', ') || '(비어 있음)'}</b></p>
          <p>규칙의 <code>output.columns</code> 를 이 이름들로 맞추고 <code>"templateFile": "${esc(h.dataset.headers)}", "headerRow": ${Number(row)}</code> 를 넣으면 항상 이 양식으로 나옵니다.</p>
          <p><code>${esc(JSON.stringify(r.headers))}</code></p>`;
      });
    }
    const d = e.target.closest('[data-delform]');
    if (d && confirm(d.dataset.delform + ' 양식을 삭제할까요?')) {
      guard(null, async () => { await api('/api/form-templates', 'DELETE', { name: d.dataset.delform }); await refresh(); });
    }
  });

  // 규칙 편집
  function loadRuleEditor() {
    $('#rule-pick').innerHTML = opts(S.rules.map(r => ({ value: r.id, label: r.name })), $('#rule-pick').value);
    $('#rule-json').value = JSON.stringify(S.rules, null, 2);
    delete $('#rule-json').dataset.dirty;
    $('#rule-errors').textContent = '';
  }
  $('#rule-json').addEventListener('input', () => { $('#rule-json').dataset.dirty = '1'; });

  function parseRulesJson() {
    try {
      const v = JSON.parse($('#rule-json').value);
      if (!Array.isArray(v)) throw new Error('맨 바깥은 [ ... ] 목록이어야 합니다.');
      return v;
    } catch (e) {
      $('#rule-errors').textContent = 'JSON 형식 오류: ' + e.message;
      throw e;
    }
  }
  $('#rule-dup').addEventListener('click', () => {
    const rules = parseRulesJson();
    const src = rules.find(r => r.id === $('#rule-pick').value);
    if (!src) return;
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = src.id + '-copy-' + Date.now().toString(36).slice(-4);
    copy.name = src.name + ' (복사본)';
    rules.push(copy);
    $('#rule-json').value = JSON.stringify(rules, null, 2);
    $('#rule-json').dataset.dirty = '1';
    toast('복제했습니다. 맨 아래에서 고친 뒤 저장하세요.');
  });
  $('#rule-test').addEventListener('click', e => {
    let rules;
    try { rules = parseRulesJson(); } catch (err) { return; }
    const rule = rules.find(r => r.id === $('#rule-pick').value) || rules[rules.length - 1];
    $('#rule-errors').textContent = '';
    runOrganize(rule, e.currentTarget);
  });
  $('#rule-save').addEventListener('click', e => {
    let rules;
    try { rules = parseRulesJson(); } catch (err) { return; }
    guard(e.currentTarget, async () => {
      try {
        await api('/api/rules', 'PUT', { rules });
      } catch (err) { $('#rule-errors').textContent = err.message; throw err; }
      delete $('#rule-json').dataset.dirty;
      await refresh();
      toast('규칙을 저장했습니다.');
    });
  });
  $('#rule-reset').addEventListener('click', e => {
    if (!confirm('기본 규칙으로 되돌릴까요? 직접 만든 규칙은 지워집니다.')) return;
    guard(e.currentTarget, async () => { await api('/api/rules/reset', 'POST', {}); delete $('#rule-json').dataset.dirty; await refresh(); });
  });

  // ════════════════════ ② 엑셀 캡처 ════════════════════
  let presetId = null;
  let presetCat = '';
  let capFile = null;
  let capCanvas = null;

  function renderPresets() {
    const cats = Array.from(new Set(S.presets.map(p => p.category || '기타')));
    $('#cat-list').innerHTML = cats.map(c => `<option value="${esc(c)}">`).join('');
    $('#preset-cats').innerHTML = [''].concat(cats).map(c => `<button class="chip" data-cat="${esc(c)}" aria-pressed="${c === presetCat}">${esc(c || '전체')}</button>`).join('');
    const list = S.presets.filter(p => !presetCat || (p.category || '기타') === presetCat);
    $('#preset-list').innerHTML = list.length ? list.map(p => `<div class="preset" data-preset="${esc(p.id)}" aria-selected="${p.id === presetId}" tabindex="0">
      <b>${esc(p.name)}</b> <span class="badge gray">${esc(p.category || '기타')}</span>
      <small>${esc(p.sheet || 'first')} 시트 · ${esc(p.range)}${p.filePath ? ' · 📌 ' + esc(p.filePath) : ''}</small>
      ${p.note ? `<small>${esc(p.note)}</small>` : ''}</div>`).join('') : '<p class="muted">캡처 설정이 없습니다.</p>';
    if (!presetId && S.presets[0]) selectPreset(S.presets[0].id);
    else fillPresetForm();
  }

  function selectPreset(id) {
    presetId = id;
    document.querySelectorAll('.preset').forEach(el => el.setAttribute('aria-selected', String(el.dataset.preset === id)));
    fillPresetForm();
  }

  function fillPresetForm() {
    const p = S.presets.find(x => x.id === presetId) || { name: '', category: presetCat || '', sheet: 'first', range: 'A1:H30', scale: 2, filePath: '', note: '' };
    const f = $('#preset-form').elements;
    ['name', 'category', 'sheet', 'range', 'filePath', 'note'].forEach(k => { f[k].value = p[k] || ''; });
    f.scale.value = String(p.scale || 2);
    f.gridlines.checked = !!p.gridlines;
    $('#preset-form-title').textContent = presetId ? '캡처 설정 — ' + p.name : '새 캡처 설정';
    $('#cap-which').textContent = presetId ? '— ' + p.name : '';
    $('#preset-delete').hidden = !presetId;
  }

  $('#preset-cats').addEventListener('click', e => {
    const c = e.target.closest('[data-cat]');
    if (c) { presetCat = c.dataset.cat; renderPresets(); }
  });
  $('#preset-list').addEventListener('click', e => { const p = e.target.closest('[data-preset]'); if (p) selectPreset(p.dataset.preset); });
  $('#preset-list').addEventListener('keydown', e => { const p = e.target.closest('[data-preset]'); if (p && e.key === 'Enter') selectPreset(p.dataset.preset); });
  $('#preset-new').addEventListener('click', () => { presetId = null; renderPresets(); $('#preset-form').elements.name.focus(); });

  function presetFromForm() {
    const f = $('#preset-form').elements;
    return {
      id: presetId || 'p-' + Date.now().toString(36),
      name: f.name.value.trim(), category: f.category.value.trim() || '기타', sheet: f.sheet.value.trim() || 'first',
      range: f.range.value.trim().toUpperCase().replace('PRINT', 'print').replace('AUTO', 'auto'),
      scale: Number(f.scale.value) || 2, gridlines: f.gridlines.checked, filePath: f.filePath.value.trim(), note: f.note.value.trim(),
    };
  }

  $('#preset-save').addEventListener('click', e => {
    const p = presetFromForm();
    if (!p.name || !p.range) return toast('이름과 범위를 입력하세요.');
    const list = S.presets.filter(x => x.id !== p.id).concat([p]);
    const ordered = S.presets.some(x => x.id === p.id) ? S.presets.map(x => (x.id === p.id ? p : x)) : list;
    guard(e.currentTarget, async () => {
      await api('/api/presets', 'PUT', { presets: ordered });
      presetId = p.id;
      await refresh();
      toast('캡처 설정을 저장했습니다.');
    });
  });
  $('#preset-delete').addEventListener('click', e => {
    const p = S.presets.find(x => x.id === presetId);
    if (!p || !confirm(p.name + ' 설정을 삭제할까요?')) return;
    guard(e.currentTarget, async () => {
      await api('/api/presets', 'PUT', { presets: S.presets.filter(x => x.id !== presetId) });
      presetId = null;
      await refresh();
    });
  });

  $('#cap-file').addEventListener('change', e => {
    capFile = e.target.files[0] || null;
    $('#cap-info').textContent = capFile ? `선택한 파일: ${capFile.name}` : '';
    e.target.value = '';
  });

  $('#cap-run').addEventListener('click', e => {
    const preset = presetFromForm();
    if (!preset.range) return toast('범위를 입력하세요.');
    guard(e.currentTarget, async () => {
      const body = { preset };
      if (capFile) body.file = await fileToPayload(capFile);
      const r = await api('/api/capture', 'POST', body);
      const stage = $('#cap-stage');
      stage.innerHTML = r.html;
      $('#cap-info').textContent = `${r.source} · ${r.sheet} 시트 · ${r.range}` + (r.modified ? ` · 파일 수정 ${new Date(r.modified).toLocaleString('ko-KR')}` : '') + ` · 시트 목록: ${r.sheets.join(', ')}`;
      capCanvas = await window.html2canvas(stage, { scale: preset.scale || 2, backgroundColor: '#ffffff', logging: false });
      $('#cap-image').innerHTML = '';
      const img = new Image();
      img.alt = preset.name + ' 캡처';
      img.src = capCanvas.toDataURL('image/png');
      $('#cap-image').appendChild(img);
      $('#cap-download').disabled = false;
      $('#cap-copy').disabled = false;
      toast('캡처했습니다. PNG 저장 또는 이미지 복사 후 카톡에 붙여넣으세요.');
    });
  });

  $('#cap-download').addEventListener('click', () => {
    if (!capCanvas) return;
    const p = presetFromForm();
    const a = document.createElement('a');
    const d = new Date();
    a.download = `${p.category}_${p.name}_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.png`.replace(/[\\/:*?"<>|]/g, '_');
    a.href = capCanvas.toDataURL('image/png');
    a.click();
  });
  $('#cap-copy').addEventListener('click', () => {
    if (!capCanvas) return;
    capCanvas.toBlob(async blob => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast('이미지를 복사했습니다. 카톡 대화창에 Ctrl+V');
      } catch (err) {
        toast('이 브라우저에서는 이미지 복사가 안 됩니다. PNG 저장을 쓰세요.');
      }
    }, 'image/png');
  });

  // ════════════════════ ③ 키워드 메시지 ════════════════════
  let prepared = null;

  function renderTemplates() {
    $('#msg-chips').innerHTML = S.templates.map(t => `<button class="chip" data-kw="${esc(t.keywords[0])}" title="${esc(t.title)}${t.autoTarget ? ' · 자동 대상: ' + esc(S.autoTargets[t.autoTarget]) : ''}">${esc(t.keywords[0])} <span class="muted">${esc(t.title)}</span></button>`).join('');
    const chSel = $('#msg-channel').value || (S.settings.defaultChannel || 'preview');
    $('#msg-channel').innerHTML = opts(Object.entries(S.channels).map(([k, v]) => ({ value: k, label: (v.ready ? '' : '⚠ ') + v.label + (v.ready ? '' : ' — 설정 필요') })), chSel);
    if (!$('#tpl-editor').open || !$('#tpl-list').dataset.dirty) renderTplEditor(S.templates);
  }

  $('#msg-chips').addEventListener('click', e => {
    const c = e.target.closest('[data-kw]');
    if (!c) return;
    $('#msg-cmd').value = c.dataset.kw + ' ';
    $('#msg-cmd').focus();
  });

  $('#msg-form').addEventListener('submit', e => {
    e.preventDefault();
    const cmd = $('#msg-cmd').value.trim();
    if (!cmd) return toast('키워드를 입력하세요.');
    guard(null, async () => {
      prepared = await api('/api/messages/prepare', 'POST', { command: cmd });
      renderPrepared();
    });
  });

  function renderPrepared() {
    const p = prepared;
    $('#closing-panel').hidden = p.workflow !== 'closing';
    if (p.workflow === 'closing') {
      $('#msg-result').hidden = true;
      $('#closing-subject').textContent = p.subject ? `— ${p.subject}님` : '';
      $('#closing-warnings').innerHTML = p.warnings.length ? `<div class="warn-box">${esc(p.warnings.join('\n'))}</div>` : '';
      $('#closing-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    $('#msg-result').hidden = false;
    $('#msg-title').textContent = `${p.template.title} — ${p.messages.length}명` + (p.autoTarget ? ` (${p.autoTarget})` : '');
    $('#msg-warnings').innerHTML = p.warnings.length ? `<div class="warn-box">${esc(p.warnings.join('\n'))}</div>` : '';
    $('#msg-list').innerHTML = p.messages.length ? p.messages.map((m, i) => `<div class="msg" data-i="${i}">
      <header><input type="checkbox" class="msg-on" checked aria-label="${esc(m.name)} 포함">
        <b>${esc(m.name)}</b><span class="muted">${esc(m.phone || '번호 없음')}</span>
        <span class="grow"></span>${m.alimtalk ? '<span class="badge">알림톡</span>' : ''}
        <button class="btn small" type="button" data-copymsg="${i}">복사</button></header>
      <textarea class="msg-text" aria-label="${esc(m.name)} 메시지">${esc(m.text)}</textarea>
      <div class="status muted" id="msg-status-${i}"></div></div>`).join('')
      : '<p class="empty">보낼 고객이 없습니다.</p>';
    $('#msg-send').disabled = !p.messages.length;
  }

  $('#msg-list').addEventListener('click', async e => {
    const b = e.target.closest('[data-copymsg]');
    if (!b) return;
    const ta = b.closest('.msg').querySelector('.msg-text');
    try { await navigator.clipboard.writeText(ta.value); } catch (err) { ta.select(); document.execCommand('copy'); }
    toast('복사했습니다.');
  });

  $('#msg-send').addEventListener('click', () => {
    if (!prepared) return;
    const msgs = Array.from(document.querySelectorAll('#msg-list .msg')).filter(el => el.querySelector('.msg-on').checked).map(el => {
      const m = prepared.messages[Number(el.dataset.i)];
      return Object.assign({}, m, { text: el.querySelector('.msg-text').value, _i: Number(el.dataset.i) });
    });
    if (!msgs.length) return toast('보낼 고객을 하나 이상 고르세요.');
    const left = msgs.filter(m => /\{[^{}\s]+\}/.test(m.text));
    if (left.length) return toast(`${left.map(m => m.name).join(', ')}: 채워지지 않은 {빈칸}이 있습니다.`);
    const ch = $('#msg-channel').value;
    const chInfo = S.channels[ch];
    if (ch !== 'preview' && !chInfo.ready) return toast('채널·설정 탭에서 이 채널을 먼저 연결하세요.');
    $('#confirm-text').innerHTML = ch === 'preview'
      ? `${msgs.length}건을 <b>미리보기</b>로 기록합니다 (실제로 보내지 않음).`
      : `<b>${msgs.length}명</b>에게 <b>${esc(chInfo.label)}</b>(으)로 보냅니다.<br><span class="muted">${esc(msgs.map(m => m.name).join(', '))}</span><br><br>광고성 내용은 수신 동의를 받은 고객에게만 보내세요.`;
    const dlg = $('#confirm-dialog');
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', async function onClose() {
      dlg.removeEventListener('close', onClose);
      if (dlg.returnValue !== 'ok') return;
      await guard($('#msg-send'), async () => {
        const r = await api('/api/messages/send', 'POST', { messages: msgs.map(({ _i, missing, ...m }) => m), channel: ch, confirm: true, templateId: prepared.template.id });
        r.results.forEach((res, k) => {
          const el = $('#msg-status-' + msgs[k]._i);
          if (el) el.innerHTML = res.preview ? '<span class="badge gray">미리보기 기록</span>'
            : res.ok ? `<span class="badge ok">보냄${res.note ? ' · ' + esc(res.note) : ''}</span>` : `<span class="badge bad">실패</span> ${esc(res.error)}`;
        });
        toast(ch === 'preview' ? '미리보기로 기록했습니다.' : `보냄 ${r.sent}건, 실패 ${r.failed}건`);
        renderLog();
      });
    });
  });

  async function renderLog() {
    try {
      const log = await api('/api/messages/log');
      $('#log-table').innerHTML = log.length
        ? '<tr><th>시각</th><th>채널</th><th>받는 분</th><th>결과</th></tr>' + log.slice(0, 100).map(l => `<tr title="${esc(l.text)}">
            <td>${esc(new Date(l.at).toLocaleString('ko-KR'))}</td><td>${esc(l.channel)}</td><td>${esc(l.name)} <span class="muted">${esc(l.to)}</span></td>
            <td>${l.preview ? '<span class="badge gray">미리보기</span>' : l.ok ? '<span class="badge ok">성공</span>' : '<span class="badge bad">실패</span> ' + esc(l.error)}</td></tr>`).join('')
        : '<tr><td class="muted">기록이 없습니다.</td></tr>';
    } catch (e) { /* 무시 */ }
  }

  // 양식 편집기
  function renderTplEditor(list) {
    const autoOpts = [{ value: '', label: '(없음 — 이름을 꼭 입력)' }].concat(Object.entries(S.autoTargets).map(([k, v]) => ({ value: k, label: v })));
    $('#tpl-list').innerHTML = list.map((t, i) => `<div class="tpl" data-i="${i}">
      <div class="form-grid">
        <label>제목 <input data-k="title" value="${esc(t.title)}"></label>
        <label>키워드 (쉼표 구분) <input data-k="keywords" value="${esc((t.keywords || []).join(', '))}"></label>
        <label>이름 없이 입력 시 자동 대상 <select data-k="autoTarget">${opts(autoOpts, t.autoTarget || '')}</select></label>
        <label>알림톡 템플릿 ID (선택) <input data-k="alimtalkId" value="${esc((t.alimtalk || {}).templateId || '')}"></label>
        <label class="full">내용 <textarea data-k="text">${esc(t.text)}</textarea></label>
      </div>
      <div class="toolbar" style="margin-top:6px"><span class="muted grow">id: ${esc(t.id)}</span><button class="btn small danger" type="button" data-deltpl="${i}">이 양식 삭제</button></div>
    </div>`).join('');
    $('#tpl-list')._data = JSON.parse(JSON.stringify(list));
    delete $('#tpl-list').dataset.dirty;
  }

  function collectTemplates() {
    const base = $('#tpl-list')._data || [];
    return Array.from(document.querySelectorAll('#tpl-list .tpl')).map(el => {
      const t = JSON.parse(JSON.stringify(base[Number(el.dataset.i)] || {}));
      const v = k => el.querySelector(`[data-k="${k}"]`).value;
      t.title = v('title').trim();
      t.keywords = v('keywords').split(/[,，]/).map(s => s.trim().replace(/\s+/g, '')).filter(Boolean);
      t.text = v('text');
      if (v('autoTarget')) t.autoTarget = v('autoTarget'); else delete t.autoTarget;
      const aid = v('alimtalkId').trim();
      if (aid) {
        t.alimtalk = Object.assign({ variables: {} }, t.alimtalk, { templateId: aid });
        if (!Object.keys(t.alimtalk.variables || {}).length) {
          const vars = {};
          (t.text.match(/\{([^{}\s]+)\}/g) || []).forEach(m => { vars['#' + m] = m; });
          t.alimtalk.variables = vars;
        }
      } else if (t.alimtalk) t.alimtalk.templateId = '';
      if (!t.id) t.id = 't-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      return t;
    });
  }

  $('#tpl-list').addEventListener('input', () => { $('#tpl-list').dataset.dirty = '1'; });
  $('#tpl-list').addEventListener('click', e => {
    const d = e.target.closest('[data-deltpl]');
    if (!d) return;
    const list = collectTemplates();
    list.splice(Number(d.dataset.deltpl), 1);
    renderTplEditor(list);
    $('#tpl-list').dataset.dirty = '1';
  });
  $('#tpl-add').addEventListener('click', () => {
    const list = collectTemplates();
    list.push({ id: '', title: '새 양식', keywords: ['새키워드'], text: '{이름}님, 안녕하세요. {설계사}입니다.\n' });
    renderTplEditor(list);
    $('#tpl-list').dataset.dirty = '1';
  });
  $('#tpl-save').addEventListener('click', e => {
    const list = collectTemplates();
    guard(e.currentTarget, async () => {
      $('#tpl-errors').textContent = '';
      try { await api('/api/message-templates', 'PUT', { templates: list }); } catch (err) { $('#tpl-errors').textContent = err.message; throw err; }
      delete $('#tpl-list').dataset.dirty;
      await refresh();
      toast('메시지 양식을 저장했습니다.');
    });
  });
  $('#tpl-reset').addEventListener('click', e => {
    if (!confirm('기본 메시지 양식으로 되돌릴까요?')) return;
    guard(e.currentTarget, async () => { await api('/api/message-templates/reset', 'POST', {}); delete $('#tpl-list').dataset.dirty; await refresh(); });
  });

  // ── 클로징 후속조치 ──────────────────────────────────────────
  let closingXlsx = null, closingPdfs = [], closingImages = [];
  function showClosingFiles() {
    $('#closing-files').textContent = [closingXlsx ? `보장분석표: ${closingXlsx.name}` : '보장분석표 엑셀을 선택하세요.', closingPdfs.length ? `PDF: ${closingPdfs.map(f => f.name).join(', ')}` : ''].filter(Boolean).join('  ·  ');
  }
  $('#closing-xlsx').addEventListener('change', e => { closingXlsx = e.target.files[0] || null; e.target.value = ''; showClosingFiles(); });
  $('#closing-pdfs').addEventListener('change', e => { closingPdfs = Array.from(e.target.files); e.target.value = ''; showClosingFiles(); });

  $('#closing-run').addEventListener('click', e => {
    if (!closingXlsx) return toast('보장분석표 엑셀을 먼저 선택하세요.');
    guard(e.currentTarget, async () => {
      const body = {
        file: await fileToPayload(closingXlsx),
        pdfs: await Promise.all(closingPdfs.map(fileToPayload)),
        vars: (prepared && prepared.vars) || {},
        subject: (prepared && prepared.subject) || '',
      };
      const r = await api('/api/closing', 'POST', body);
      const warns = ((prepared && prepared.warnings) || []).concat(r.warnings);
      const chg = r.members.filter(m => m.changes && (m.changes.added.length || m.changes.removed.length)).map(m =>
        `${m.name}님 — 새 계약 ${m.changes.added.length}건: ${m.changes.added.map(c => `${c.company} ${c.product}`).join(', ') || '없음'}\n` +
        `　　해지·정리 ${m.changes.removed.length}건: ${m.changes.removed.map(c => `${c.company} ${c.product}`).join(', ') || '없음'}`);
      $('#closing-warnings').innerHTML = (warns.length ? `<div class="warn-box">${esc(warns.join('\n'))}</div>` : '')
        + (chg.length ? `<div class="info-box">${esc('보장분석표 (전)→(후) 변경\n' + chg.join('\n'))}</div>` : '');
      $('#closing-notice').value = r.notice;
      $('#closing-greeting').value = r.greeting;
      $('#closing-out').hidden = false;
      // 시트마다 이미지로
      closingImages = [];
      $('#closing-caps').innerHTML = '';
      // 고정 이미지(보험사 전화번호 → 명함 앞·뒤)를 맨 앞에
      for (const a of r.assets || []) {
        closingImages.push({ name: a.fileName, url: a.url });
        const box = document.createElement('div');
        box.className = 'closing-cap fixed';
        box.innerHTML = `<img alt="${esc(a.label)}" src="${a.url}"><div class="name">${esc(a.fileName)}<br><span class="muted">고정 이미지 · ${esc(a.label)}</span></div><a class="btn small" download="${esc(a.fileName)}" href="${a.url}">저장</a>`;
        $('#closing-caps').appendChild(box);
      }
      const stage = $('#closing-stage');
      for (const c of r.captures) {
        stage.innerHTML = c.html;
        const w = stage.scrollWidth || 1000;
        const scale = Math.max(1, Math.min(2, 12000 / w));
        const canvas = await window.html2canvas(stage, { scale, backgroundColor: '#ffffff', logging: false });
        const url = canvas.toDataURL('image/png');
        closingImages.push({ name: c.fileName, url });
        const box = document.createElement('div');
        box.className = 'closing-cap';
        box.innerHTML = `<img alt="${esc(c.member)}님 보장분석 ${esc(c.kind)}" src="${url}"><div class="name">${esc(c.fileName)}<br><span class="muted">${esc(c.sheet)} · ${esc(c.range)}</span></div><a class="btn small" download="${esc(c.fileName)}" href="${url}">PNG 저장</a>`;
        $('#closing-caps').appendChild(box);
      }
      stage.innerHTML = '';
      toast(`이미지 ${closingImages.length}장(고정 ${(r.assets || []).length}장 포함)과 공지·인사 멘트를 만들었습니다.`);
    });
  });
  $('#closing-save-all').addEventListener('click', () => {
    closingImages.forEach((im, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.download = im.name; a.href = im.url; a.click();
    }, i * 300));
  });
  $('#closing-out').addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    try { await navigator.clipboard.writeText($('#' + b.dataset.copy).value); toast('복사했습니다. 카톡에 붙여넣으세요.'); }
    catch (err) { $('#' + b.dataset.copy).select(); toast('Ctrl+C 로 복사하세요.'); }
  });

  function renderClosingForm() {
    const f = $('#closing-form');
    const c = S.closing || {};
    f.elements.header.value = c.header || '';
    f.elements.greeting.value = c.greeting || '';
    f.elements.cardPayOk.value = (c.cardPayOk || []).join(', ');
    f.elements.cardPayNo.value = (c.cardPayNo || []).join(', ');
    renderClosingAssets();
  }
  async function renderClosingAssets() {
    const box = $('#closing-assets');
    box.innerHTML = '';
    for (const a of S.closingAssets || []) {
      const el = document.createElement('div');
      el.className = 'closing-cap';
      el.innerHTML = `<div class="name"><b>${esc(a.label)}</b> — ${a.registered ? '등록됨' : '<span class="muted">없음</span>'}</div>`
        + (a.registered ? '<img alt="">' : '<div class="asset-empty muted">이미지 없음</div>')
        + `<div class="toolbar"><label class="btn small">올리기<input type="file" accept="image/png,image/jpeg,image/webp" hidden data-asset="${a.slot}"></label>`
        + (a.registered ? `<button class="btn small danger" type="button" data-asset-del="${a.slot}">지우기</button>` : '') + '</div>';
      box.appendChild(el);
      if (a.registered) api('/api/closing-assets/preview?slot=' + encodeURIComponent(a.slot)).then(r => { if (r.url) el.querySelector('img').src = r.url; }).catch(() => {});
    }
  }
  $('#closing-assets').addEventListener('change', e => {
    const inp = e.target.closest('[data-asset]');
    if (!inp || !inp.files[0]) return;
    const file = inp.files[0];
    guard(null, async () => {
      S = await api('/api/closing-assets', 'PUT', { slot: inp.dataset.asset, file: await fileToPayload(file) });
      renderClosingAssets();
      toast('고정 이미지를 등록했습니다.');
    });
  });
  $('#closing-assets').addEventListener('click', e => {
    const b = e.target.closest('[data-asset-del]');
    if (!b || !confirm('이 고정 이미지를 지울까요?')) return;
    guard(b, async () => {
      S = await api('/api/closing-assets?slot=' + encodeURIComponent(b.dataset.assetDel), 'DELETE');
      renderClosingAssets();
    });
  });
  $('#closing-form').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    guard(e.submitter, async () => {
      S = await api('/api/closing-config', 'PUT', { header: f.elements.header.value, greeting: f.elements.greeting.value, cardPayOk: f.elements.cardPayOk.value, cardPayNo: f.elements.cardPayNo.value });
      renderClosingForm();
      toast('클로징 후속조치 양식을 저장했습니다.');
    });
  });
  $('#closing-reset').addEventListener('click', e => {
    if (!confirm('클로징 후속조치 양식을 기본값으로 되돌릴까요?')) return;
    guard(e.currentTarget, async () => { S = await api('/api/closing-config/reset', 'POST', {}); renderClosingForm(); });
  });

  // ════════════════════ ④ 상담 녹음 ════════════════════
  let csFile = null;
  const csStatus = t => { $('#cs-status').textContent = t; };
  $('#cs-file').addEventListener('change', e => {
    csFile = e.target.files[0] || null;
    e.target.value = '';
    csStatus(csFile ? `선택한 파일: ${csFile.name}` : '');
    const m = csFile && /^(.+?)님/.exec(csFile.name);
    if (m && !$('#cs-name').value) $('#cs-name').value = m[1].replace(/^.*[_\s]/, '');
  });

  // 브라우저가 녹음을 풀어서 16kHz 모노 16비트로 바꿈
  async function decodeTo16k(file) {
    const raw = await file.arrayBuffer();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    let audio;
    try { audio = await ctx.decodeAudioData(raw); } catch (e) {
      throw new Error('이 녹음 형식을 브라우저가 열지 못했습니다. m4a·mp3·wav 로 바꿔 넣거나, 녹취 글자(.txt)를 넣어 주세요.');
    } finally { ctx.close && ctx.close(); }
    const off = new OfflineAudioContext(1, Math.ceil(audio.duration * 16000), 16000);
    const src = off.createBufferSource();
    src.buffer = audio; src.connect(off.destination); src.start();
    const f32 = (await off.startRendering()).getChannelData(0);
    const i16 = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(f32[i] * 32767)));
    return { i16, seconds: audio.duration };
  }
  function i16ToBase64(i16) {
    const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function csAnalyze() {
    const r = await api('/api/consult/analyze', 'POST', { text: $('#cs-text').value, name: $('#cs-name').value.trim() });
    $('#cs-card').value = r.card;
    $('#cs-out').hidden = false;
    const found = r.analysis.items.filter(i => i.sentences.length).length;
    return found;
  }

  $('#cs-run').addEventListener('click', e => {
    if (!csFile) return toast('녹음 또는 녹취 파일을 선택하세요.');
    guard(e.currentTarget, async () => {
      try { await csRun(); } catch (err) { csStatus('⚠ ' + err.message); $('#cs-progress').hidden = true; throw err; }
    });
  });
  async function csRun() {
    {
      const prog = $('#cs-progress');
      if (/\.txt$/i.test(csFile.name) || csFile.type === 'text/plain') {
        $('#cs-text').value = await csFile.text();
      } else {
        csStatus('녹음을 여는 중…');
        const { i16, seconds } = await decodeTo16k(csFile);
        const CHUNK = 16000 * 300; // 5분씩 나눠 변환
        const parts = [];
        prog.hidden = false; prog.value = 0;
        for (let i = 0, k = 1, n = Math.ceil(i16.length / CHUNK); i < i16.length; i += CHUNK, k++) {
          csStatus(`글자로 바꾸는 중… ${k}/${n} (녹음 ${Math.round(seconds / 60)}분${k === 1 ? ' · 처음이면 음성인식 모델을 내려받는 중일 수 있습니다' : ''})`);
          const r = await api('/api/consult/transcribe', 'POST', { pcm16: i16ToBase64(i16.subarray(i, i + CHUNK)) });
          parts.push(r.text);
          prog.value = Math.round((k / n) * 100);
          $('#cs-text').value = parts.join('\n');
          $('#cs-out').hidden = false;
        }
        prog.hidden = true;
      }
      const found = await csAnalyze();
      csStatus(`정리했습니다. 8개 항목 중 ${found}개에서 근거 문장을 찾았습니다.${found < 8 ? ' 나머지는 "녹음에 없음"으로 남겼습니다.' : ''}`);
    }
  }
  $('#cs-reanalyze').addEventListener('click', e => guard(e.currentTarget, async () => { await csAnalyze(); toast('다시 정리했습니다.'); }));
  $('#cs-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#cs-card').value); toast('복사했습니다.'); } catch (err) { $('#cs-card').select(); toast('Ctrl+C 로 복사하세요.'); }
  });
  $('#cs-save').addEventListener('click', e => {
    const name = $('#cs-name').value.trim();
    if (!name) return toast('고객 이름을 넣어 주세요.');
    guard(e.currentTarget, async () => {
      const r = await api('/api/consult/save', 'POST', { name, card: $('#cs-card').value, text: $('#cs-text').value, saveTranscript: $('#cs-keep-text').checked });
      toast(r.customerFound ? `${name}님 기록에 저장하고 고객 메모에도 남겼습니다.` : `저장했습니다. (고객 데이터에 ${name}님이 없어 메모는 남기지 않았습니다)`);
      renderConsultHistory();
    });
  });
  async function renderConsultHistory() {
    const list = await api('/api/consult');
    $('#cs-history').innerHTML = list.length ? list.map(x => `<details class="msg"><summary>${esc(x.date)} · ${esc(x.name)}님</summary><pre style="white-space:pre-wrap">${esc(x.card)}</pre></details>`).join('') : '<p class="muted">아직 저장한 요약이 없습니다.</p>';
  }
  $('#cs-history-box').addEventListener('toggle', e => { if (e.target.open) renderConsultHistory(); });

  // ════════════════════ 고객 데이터 ════════════════════
  let custCache = [];
  async function renderCustomers() {
    await guard(null, async () => {
      custCache = await api('/api/customers');
      drawCustomers();
    });
  }
  function drawCustomers() {
    const q = $('#cust-search').value.trim();
    const list = custCache.filter(c => !q || (c.name || '').includes(q) || (c.phone || '').includes(q));
    $('#cust-count').textContent = `(${custCache.length}명)`;
    $('#cust-table').innerHTML = list.length
      ? '<tr><th>이름</th><th>연락처</th><th>생년월일</th><th>단계</th><th>계약일</th><th>태그</th></tr>' + list.slice(0, 500).map(c => `<tr>
          <td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td>${esc(c.birth)}</td><td>${esc(c.stage)}</td><td>${esc(c.contractDate)}</td>
          <td>${(c.tags || []).map(t => `<span class="badge ${t === '수신거부' ? 'bad' : 'gray'}">${esc(t)}</span>`).join(' ')}</td></tr>`).join('')
      : '<tr><td class="empty">고객 데이터가 없습니다.</td></tr>';
  }
  $('#cust-search').addEventListener('input', drawCustomers);
  $('#cust-import').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => guard(null, async () => {
      let data;
      try { data = JSON.parse(reader.result); } catch (err) { throw new Error('JSON 파일이 아닙니다.'); }
      const replace = custCache.length && confirm('기존 고객 데이터를 지우고 바꿀까요?\n[취소]를 누르면 합칩니다.');
      const r = await api('/api/customers/import', 'POST', { backup: data, mode: replace ? 'replace' : 'merge' });
      toast(`고객 ${r.added}명 추가, ${r.updated}명 갱신 (총 ${r.total}명)`);
      renderCustomers();
    }).finally(() => { e.target.value = ''; });
    reader.readAsText(f);
  });
  $('#cust-clear').addEventListener('click', e => {
    if (!confirm('업무도우미의 고객 데이터를 모두 지울까요? (기반관리 화면의 데이터는 그대로입니다)')) return;
    guard(e.currentTarget, async () => { await api('/api/customers', 'DELETE', {}); renderCustomers(); });
  });

  // ════════════════════ 설정 ════════════════════
  function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
  function setPath(obj, p, v) {
    const ks = p.split('.');
    let o = obj;
    ks.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; });
    o[ks[ks.length - 1]] = v;
  }

  function renderSettings() {
    renderClosingForm();
    const f = $('#settings-form');
    f.elements.defaultChannel.innerHTML = opts(Object.entries(S.channels).map(([k, v]) => ({ value: k, label: v.label })), S.settings.defaultChannel || 'preview');
    Array.from(f.elements).forEach(el => {
      if (!el.name || el.name === 'defaultChannel') return;
      let v = getPath(S.settings, el.name);
      if (el.name === 'consultModel' && !v) v = 'small';
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v == null ? '' : v;
    });
    ['kakaoMemo', 'solapi', 'webhook'].forEach(k => {
      $('#st-' + k).innerHTML = S.channels[k].ready ? '<span class="badge ok">연결됨</span>' : '<span class="badge gray">미설정</span>';
    });
    $('#redirect-uri').textContent = location.origin.replace('127.0.0.1', 'localhost') + '/oauth/kakao/callback';
    $('#data-dir').textContent = S.dataDir;
  }

  $('#settings-form').addEventListener('submit', e => {
    e.preventDefault();
    const body = {};
    Array.from(e.target.elements).forEach(el => {
      if (!el.name) return;
      setPath(body, el.name, el.type === 'checkbox' ? el.checked : el.value.trim());
    });
    guard(e.submitter, async () => {
      S = await api('/api/settings', 'PUT', body);
      renderSettings();
      renderTemplates();
      toast('설정을 저장했습니다.');
    });
  });
  $('#kakao-connect').addEventListener('click', e => {
    if (!S.settings.channels || !S.settings.channels.kakaoMemo || !S.settings.channels.kakaoMemo.restApiKey) {
      e.preventDefault();
      toast('REST API 키를 입력하고 [설정 저장]을 먼저 누르세요.');
    }
  });

  // ── 시작 ────────────────────────────────────────────────────
  if (location.hostname === '127.0.0.1') {
    // 카카오 Redirect URI 는 localhost 기준
    location.replace(location.href.replace('127.0.0.1', 'localhost'));
    return;
  }
  refresh().then(() => {
    const v = location.hash.slice(1);
    if (['organize', 'capture', 'message', 'consult', 'customers', 'settings'].includes(v)) show(v);
  }).catch(e => toast('서버에 연결하지 못했습니다: ' + e.message));
})();
