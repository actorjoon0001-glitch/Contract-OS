import { api } from './api.js';
import {
  SUPPLIER, emptyContract, recalc, paymentRemaining,
  fmtMan, manToKorean, normalizeContract, computeIntegrityHash,
  MOVE_OPTIONS, computeMoveFee, moveTruckQty, moveLowbedQty,
  SAMPLE_ID, sampleContract, sampleListRow,
  STAGES, stageLabel,
  MODELS, modelContract, getModel,
  SHOWROOMS, defaultTerms,
  CUSTOM_MODEL, CUSTOM_GROUPS, isCustom, customContract, customBaseSpec, payPlanOf,
} from './model.js';
import { openSignaturePad } from './sign.js';
import { loadAuthConfig, authEnabled, currentUser, login, logout, setOnAuthLost, trySSO } from './auth.js';

let editorLocked = false; // 확정·계약완료 상태이면 true (입력·서명 잠금)
let dupView = false;      // 중복 고객 타 전시장 계약 읽기전용 열람
let me = null;            // 로그인 사용자 정보 { email, name, isAdmin }

// 진행상태(stage) — 값이 없으면 확정 여부로 추정
function stageOf(row) {
  if (STAGES.some((s) => s.key === row.stage)) return row.stage;
  return row.status === 'confirmed' ? 'completed' : 'negotiating';
}

const app = document.getElementById('app');
let current = null;     // 편집 중인 계약 객체
let currentId = null;   // 저장된 계약 id (신규는 null)
let touchedItems = new Set(); // 이번 편집에서 평수·수량·단가를 직접 고친 항목 인덱스(저장된 계약도 이 항목은 재계산)
let dirty = false;      // 미저장 변경 여부

// ---------- 유틸: 경로 기반 객체 접근 ----------
function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => (o[k] ??= {}), obj);
  target[last] = value;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// 원본(수정 전) 스냅샷 대비 변경 여부 — 대표이사 서명 수정 시 바뀐 값을 '이전값(취소선)→새값(빨강)'으로 표시
function origSnapVal(path) {
  const snap = current && current.origSnapshot;
  if (!snap) return undefined;
  return getPath(snap, path);
}
function fieldDiff(path, curVal) {
  const snap = current && current.origSnapshot;
  // diff(수정 전 원본)는 대표이사 서명 수정창이 '열려있는 동안'에만 표시.
  // 수정창(24시간)이 끝나면 origSnapshot이 데이터에 남아있어도 표시하지 않음(중복 표시 방지).
  if (!snap || !unlockActive(current)) return { changed: false, oldHtml: '' };
  const ov = origSnapVal(path);
  if (ov === undefined) return { changed: false, oldHtml: '' };
  const o = String(ov ?? '').trim();
  const n = String(curVal ?? '').trim();
  if (o === n) return { changed: false, oldHtml: '' };
  return { changed: true, oldHtml: `<span class="diff-old" title="수정 전">${o ? esc(o) : '(빈칸)'}</span>` };
}
// 수정 전 원본 스냅샷 저장(최초 1회) — 대표이사 서명으로 수정 창을 열 때 원본을 보존
function captureOrigSnapshot() {
  if (!current || current.origSnapshot) return;
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  current.origSnapshot = {
    client: clone(current.client),
    siteAddress: current.siteAddress,
    items: clone(current.items),
    extraCosts: clone(current.extraCosts),
    extraNotes: current.extraNotes,
    terms: clone(current.terms),
  };
}

// 3D 홈플래너 연동 — 홈플래너에서 만든 도면을 협의도면으로 직접 받는다(postMessage)
const PLANNER_ORIGIN = 'https://seum-home-planner.netlify.app';
const PLANNER_URL = PLANNER_ORIGIN + '/';

// ---------- 라우팅 ----------
window.addEventListener('hashchange', guardedRoute);
window.addEventListener('DOMContentLoaded', boot);

// 앱 시작: 로그인 필요 여부 확인 → 필요하면 로그인 화면, 아니면 정상 라우팅
async function boot() {
  window.addEventListener('message', onPlannerMessage); // 3D 홈플래너 도면 수신
  await loadAuthConfig();
  setOnAuthLost(() => { me = null; renderLogin(); });
  // 자동 로그인(SSO): 세움os에 임베드된 경우, 부모창이 넘겨주는 세션으로 로그인 시도
  if (authEnabled() && !currentUser()) {
    app.innerHTML = '<div class="boot-loading no-print">로그인 확인 중…</div>';
    await trySSO();
  }
  if (authEnabled() && currentUser() && !me) { try { me = await api.me(); } catch { /* 401이면 authLost가 처리 */ } }
  // 로그인(접속) 기록 — 브라우저 세션당 1회만 기록(반복 렌더링 시 중복 방지)
  if (authEnabled() && me && (me.isEmployee || me.isAdmin)) {
    try {
      if (!sessionStorage.getItem('seum-login-logged')) {
        sessionStorage.setItem('seum-login-logged', '1');
        api.logLogin().catch(() => {});
      }
    } catch { /* sessionStorage 접근 불가 시 무시 */ }
  }
  // 등록된 직원 계정이 아니면 차단(로그아웃 + 안내)
  if (authEnabled() && me && !me.isAdmin && !me.isEmployee) {
    logout(); me = null;
    return renderLogin('등록된 직원 계정이 아닙니다. 관리자에게 문의하세요.');
  }
  guardedRoute();
}

// 로그인 필수 모드인데 세션이 없으면 로그인 화면으로 가로챈다.
function guardedRoute() {
  if (authEnabled() && !currentUser()) return renderLogin();
  route();
}

async function route() {
  const hash = location.hash || '#/';
  if (hash === '#/' || hash === '') return renderList();
  if (hash === '#/admin') return renderAdmin();
  if (hash === '#/trash') return renderTrash();
  if (hash === '#/new') return openEditor(null, null); // 모델 갤러리 없이 바로 기본 계약서(통합)
  const mNew = hash.match(/^#\/new\/([\w-]+)$/);
  if (mNew) return openEditor(null, mNew[1] === 'blank' ? null : mNew[1]);
  if (hash === `#/edit/${SAMPLE_ID}`) return openEditor(SAMPLE_ID);
  const m = hash.match(/^#\/edit\/(\d+)$/);
  if (m) return openEditor(Number(m[1]));
  renderList();
}

function go(hash) {
  if (dirty && !confirm('저장하지 않은 변경사항이 있습니다. 이동하시겠습니까?')) return;
  dirty = false;
  location.hash = hash;
}

// ---------- 로그인 화면 ----------
function renderLogin(msg = '') {
  current = null; currentId = null; dirty = false;
  app.innerHTML = `
    <div class="login-wrap no-print">
      <form class="login-card" id="login-form">
        <div class="login-brand"><span class="logo">SEUM</span> 전자 계약서</div>
        <p class="login-sub muted">세움 직원 계정(세움os)으로 로그인하세요.</p>
        <label class="login-field">이메일
          <input type="email" id="login-email" autocomplete="username" placeholder="name@seum.com" required />
        </label>
        <label class="login-field">비밀번호
          <input type="password" id="login-pw" autocomplete="current-password" placeholder="비밀번호" required />
        </label>
        <div class="login-msg danger" id="login-msg">${esc(msg)}</div>
        <button class="btn primary login-btn" type="submit">로그인</button>
      </form>
    </div>`;
  const form = document.getElementById('login-form');
  const msgEl = document.getElementById('login-msg');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('.login-btn');
    const email = document.getElementById('login-email').value;
    const pw = document.getElementById('login-pw').value;
    btn.disabled = true; btn.textContent = '로그인 중...'; msgEl.textContent = '';
    try {
      await login(email, pw);
      try { me = await api.me(); } catch { me = null; }
      // 등록된 직원 계정이 아니면 차단
      if (me && !me.isAdmin && !me.isEmployee) {
        logout(); me = null;
        msgEl.textContent = '등록된 직원 계정이 아닙니다. 관리자에게 문의하세요.';
        btn.disabled = false; btn.textContent = '로그인';
        return;
      }
      // 딥링크(#/edit/{id})로 들어와 로그인한 경우 원래 목적지로 이동, 그 외엔 현재 해시(기본 목록)
      route();
    } catch (err) {
      msgEl.textContent = err.message || '로그인에 실패했습니다.';
      btn.disabled = false; btn.textContent = '로그인';
    }
  };
  document.getElementById('login-email').focus();
}

// 상단 계정 표시(이메일 + 관리자 배지 + 로그아웃) — 로그인 모드에서만 노출
function accountChip() {
  if (!authEnabled()) return '';
  const u = me || currentUser() || {};
  const label = u.name || u.email || '';
  return `<span class="account-chip" title="${esc(u.email || '')}">
      <span class="acc-name">${esc(label)}</span>
      ${me?.isAdmin ? '<span class="acc-admin">관리자</span>' : ''}
      <button class="btn tiny acc-logout" id="logout-btn" type="button">로그아웃</button>
    </span>`;
}
function bindAccount(scope) {
  const btn = (scope || document).querySelector('#logout-btn');
  if (btn) btn.onclick = () => {
    if (!confirm('로그아웃할까요?')) return;
    logout(); me = null; renderLogin();
  };
}

// ---------- 목록 화면 ----------
let listRows = []; // 전체 목록 캐시 (전시장/영업사원/검색 필터는 클라이언트에서 처리)
let listFiltered = []; // 현재 필터 적용된 목록 (인쇄용)
const LIST_PAGE = 100;   // 화면 렌더 페이지 크기(데이터는 전부 로드, 표시만 나눠 렌더 → 렌더 속도↑)
let listShown = LIST_PAGE; // 현재 표시 중인 행 수(‘더 보기’로 증가)
let employeeList = [];  // 직원 목록(관리자 담당자 지정용) — 로드 시 1회 채움
let salesRoster = [];   // 영업사원 명부(전시장 소속) — 영업사원 필터 드롭다운용(누구나 로드)
let designTeam = [];    // 설계팀 명단(설계담당 드롭다운용) — 설계OS employees.team='설계' 기준
const listCols = () => (canManageList() ? 19 : 18); // 관리자면 '담당자' 열 추가 (+설계담당·설계진행), 모델명 열 포함
// 설계 진행 상태 (설계OS와 공유테이블로 연동) — 순서 = 진행 단계
const DESIGN_STATES = ['미착수', '영업팀협의', '도면작업', '건축사전달', '본부장검토', '완료', '보류'];
// 설계 담당 드롭다운 (설계OS와 연동) — 계약완료 건만
function designAssigneeSelect(r) {
  if (!CONTRACTED_STAGES.has(stageOf(r))) return '<span class="muted small">—</span>';
  const cur = r.design_assignee || '';
  const opts = ['<option value="">미지정</option>']
    .concat(designTeam.map((n) => `<option value="${esc(n)}" ${cur === n ? 'selected' : ''}>${esc(n)}</option>`));
  if (cur && !designTeam.includes(cur)) opts.push(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`); // 명단에 없는 기존 값 보존
  return `<select class="row-assignee" data-assignee-id="${esc(String(r.id))}" title="설계 담당 (설계OS와 연동)">${opts.join('')}</select>`;
}
// 설계 상태 변경 이력 시각 (MM/DD HH:mm)
function fmtLogWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// 설계 상태 변경 이력 HTML (누가·언제 → 상태, 관리자는 ✕ 삭제)
function designLogHtml(r) {
  const log = r.design_log || [];
  if (!log.length) return '';
  const admin = canManageList();
  const rows = log.map((e) => {
    const who = esc(e.changed_by || '?');
    const when = e.changed_at ? ` · ${esc(fmtLogWhen(e.changed_at))}` : '';
    const st = e.status ? ` → ${esc(e.status)}` : '';
    const del = admin ? `<button type="button" class="design-log-del" data-log-id="${esc(String(e.id))}" title="이 기록 삭제 (관리자)">✕</button>` : '';
    return `<span class="design-log-row"><span class="design-log-txt">${who}${when}${st}</span>${del}</span>`;
  }).join('');
  return `<div class="design-log">${rows}</div>`;
}
// 진행상태 변경 이력 HTML (누가·언제 → 진행상태, 관리자는 ✕ 삭제)
function stageLogHtml(r) {
  const log = r.stage_log || [];
  if (!log.length) return '';
  const admin = canManageList();
  const rows = log.map((e) => {
    const who = esc(e.changed_by || '?');
    const when = e.changed_at ? ` · ${esc(fmtLogWhen(e.changed_at))}` : '';
    const st = e.stage ? ` → ${esc(stageLabel(e.stage))}` : '';
    const del = admin ? `<button type="button" class="stage-log-del" data-log-id="${esc(String(e.id))}" title="이 기록 삭제 (관리자)">✕</button>` : '';
    return `<span class="design-log-row"><span class="design-log-txt">${who}${when}${st}</span>${del}</span>`;
  }).join('');
  return `<div class="design-log">${rows}</div>`;
}
function designSelect(r) {
  // 설계OS로는 '계약완료' 이후 건만 넘어가므로, 설계진행은 계약완료(및 이후 단계) 건만 표시
  if (!CONTRACTED_STAGES.has(stageOf(r))) return '<span class="muted small">—</span>';
  const cur = r.design_status || '미착수';
  return `<select class="row-design design-${esc(cur)}" data-design-id="${esc(String(r.id))}" title="설계 진행 상태 (설계OS와 연동)">`
    + DESIGN_STATES.map((s) => `<option value="${esc(s)}" ${cur === s ? 'selected' : ''}>${esc(s)}</option>`).join('')
    + `</select>`
    + designLogHtml(r);
}

async function renderList() {
  current = null; currentId = null; dirty = false;
  app.innerHTML = `
    <div class="topbar topbar-stack no-print">
      <div class="topbar-row topbar-head">
        <div class="brand"><span class="logo">SEUM</span> 전자 계약서 <small>Contract-OS</small>
          ${canSeeAdminPage() ? '<button class="btn tiny admin-btn" id="admin-btn" title="관리자 통계 페이지 (관리자 전용)">📊 관리자 페이지</button>' : ''}
        </div>
        ${accountChip()}
      </div>
      <div class="topbar-row topbar-tools">
        <input id="search" class="search" type="search" placeholder="건축주 · 연락처(뒷번호) · 현장주소 · 계약번호 · 전시장 · 영업사원 검색" />
        <select id="filter-stage" class="filter-sel">
          <option value="">진행상태 전체</option>
          ${STAGES.filter((s) => !s.hidden).map((s) => `<option value="${s.key}">${s.label}</option>`).join('')}
        </select>
        <select id="filter-month" class="filter-sel"><option value="">전체 기간</option></select>
        <span class="date-range" title="날짜(일자) 범위로 조회">
          <input type="date" id="filter-from" class="filter-date" />
          <span class="date-sep">~</span>
          <input type="date" id="filter-to" class="filter-date" />
          <button type="button" id="filter-date-clear" class="date-clear" title="날짜 초기화">✕</button>
        </span>
        <select id="filter-showroom" class="filter-sel"><option value="">전시장 전체</option></select>
        <select id="filter-sales" class="filter-sel"><option value="">영업사원 전체</option></select>
        <select id="filter-permit" class="filter-sel" title="인허가 구분으로 조회">
          <option value="">인허가 전체</option>
          <option value="permit">주택(준공용 인허가)</option>
          <option value="temporary">가설축조신고</option>
        </select>
        <select id="filter-sort" class="filter-sel" title="목록 정렬 기준">
          <option value="">번호순(최신)</option>
          <option value="date">계약일자순</option>
        </select>
        <div class="tool-actions">
          <button class="btn" id="list-print-btn" title="현재 목록 인쇄 / PDF">🖨 인쇄</button>
          <button class="btn" id="trash-btn" title="삭제된 계약 보기/복원">🗑 휴지통</button>
          <button class="btn primary" id="new-btn">+ 새 계약서</button>
          <button class="btn primary" id="new-custom-btn" title="고객 맞춤형 주택 계약서 (13~19평 평당 290 · 20평 이상 280) — 외장재·난방·바닥재·창호·가구·벽지를 옵션에서 골라 자동 계산">+ 고객 맞춤형 계약서</button>
        </div>
      </div>
    </div>
    <div class="list-wrap no-print">
      <table class="list-table">
        <thead>
          <tr>
            <th>계약번호</th><th>영업사원</th><th>건축주</th><th>모델명</th><th>현장주소</th>
            <th class="right">제품합계(만원)</th><th>계약일자</th><th class="right">계약금(만원)</th><th class="center">인허가</th><th>신분증</th><th>도면</th><th>진행상태</th><th>대표이사 승인</th>${canManageList() ? '<th>담당자</th>' : ''}<th>메모</th><th>설계담당</th><th>설계진행</th><th>수정일</th><th></th>
          </tr>
        </thead>
        <tbody id="list-body"><tr><td colspan="${listCols()}" class="muted center">불러오는 중...</td></tr></tbody>
      </table>
    </div>
    <div id="list-print" class="list-print"></div>`;

  document.getElementById('new-btn').onclick = () => go('#/new');
  document.getElementById('new-custom-btn').onclick = () => go(`#/new/${CUSTOM_MODEL.id}`); // 고객 맞춤형 양식
  document.getElementById('trash-btn').onclick = () => go('#/trash');
  document.getElementById('list-print-btn').onclick = printList;
  const adminBtn = document.getElementById('admin-btn');
  if (adminBtn) adminBtn.onclick = () => go('#/admin');
  bindAccount(app);
  document.getElementById('search').oninput = applyListFilters;
  document.getElementById('filter-stage').onchange = applyListFilters;
  // 월 선택 시 날짜 범위 초기화(충돌 방지)
  document.getElementById('filter-month').onchange = () => { setDateRange('', ''); applyListFilters(); };
  // 날짜 범위 선택 시 월 필터 초기화
  const onDate = () => { const m = document.getElementById('filter-month'); if (m) m.value = ''; applyListFilters(); };
  document.getElementById('filter-from').onchange = onDate;
  document.getElementById('filter-to').onchange = onDate;
  document.getElementById('filter-date-clear').onclick = () => { setDateRange('', ''); applyListFilters(); };
  document.getElementById('filter-showroom').onchange = applyListFilters;
  document.getElementById('filter-sales').onchange = applyListFilters;
  document.getElementById('filter-permit').onchange = applyListFilters;
  document.getElementById('filter-sort').onchange = applyListFilters;
  loadList();
}

async function loadList() {
  const body = document.getElementById('list-body');
  try {
    // 관리자면 직원 목록 1회 로드(담당자 지정 드롭다운용)
    if (canManageList() && !employeeList.length) {
      try { employeeList = await api.employees(); } catch { /* 직원 목록 실패 시 담당자 지정만 비활성 */ }
    }
    // 영업사원 명부(전시장 소속) 1회 로드 — 영업사원 필터를 명부 기준으로 구성
    if (!salesRoster.length) {
      try { salesRoster = await api.salespeople(); } catch { /* 실패 시 계약서 기준으로 폴백 */ }
    }
    // 설계팀 명단 1회 로드 — 설계담당 드롭다운용
    if (!designTeam.length) {
      try { designTeam = await api.designTeam(); } catch { /* 실패 시 미지정만 */ }
    }
    const rows = await api.list('');
    // 필터 드롭다운은 실제 계약서 기준으로 채우고(샘플 값 제외), 샘플 행은 목록 맨 아래에 고정
    populateMonthFilter(rows);
    populateShowroomFilter();
    populateSalesFilter(rows);
    listRows = [...rows, sampleListRow()];
    applyListFilters();
  } catch (err) {
    body.innerHTML = `<tr><td colspan="${listCols()}" class="center danger">목록을 불러오지 못했습니다: ${esc(err.message)}</td></tr>`;
  }
}

// 목록 날짜(월별 필터·계약일자 칸 기준): 계약된 건은 입금일, 그 외는 견적/계약일
function rowDateStr(r) { return r.deposit_date || r.contract_date || ''; }

// 월별 필터 채우기 — 데이터에 존재하는 월(YYYY-MM)만, 최근 월이 위로
function populateMonthFilter(rows) {
  const sel = document.getElementById('filter-month');
  if (!sel) return;
  const prev = sel.value;
  const months = [...new Set(rows.map((r) => rowDateStr(r).slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))]
    .sort((a, b) => b.localeCompare(a));
  sel.innerHTML = `<option value="">전체 기간</option>` + months.map((m) => {
    const [y, mo] = m.split('-');
    return `<option value="${m}">${y}년 ${Number(mo)}월</option>`;
  }).join('');
  sel.value = prev; // 선택 유지
}

function populateFilter(id, allLabel, values) {
  const sel = document.getElementById(id);
  if (!sel) return;
  const prev = sel.value;
  const distinct = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  sel.innerHTML = `<option value="">${allLabel}</option>` + distinct.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  sel.value = prev; // 선택 유지
}

// 전시장 필터: 정규화된 고정 6개 전시장만 (본사·본점→본사 전시장, 광주→광주전시장 등)
function populateShowroomFilter() {
  const sel = document.getElementById('filter-showroom');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = `<option value="">전시장 전체</option>` + SHOWROOMS.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  sel.value = prev;
}

// 영업사원 필터: 전시장별 그룹(optgroup)으로 개별 영업사원 이름 표시 (직원 명부 기준)
function populateSalesFilter(rows) {
  const sel = document.getElementById('filter-sales');
  if (!sel) return;
  const prev = sel.value;
  const byShow = {};
  if (salesRoster.length) {
    // 명부(Supabase employees) 기준 — 전시장별 실제 소속 인원. 서버가 비관리자는 본인 전시장만 내려줌.
    for (const e of salesRoster) { const n = String(e.name || '').trim(); if (!n) continue; const sh = admShowroom(e.showroom); (byShow[sh] = byShow[sh] || new Set()).add(n); }
  } else {
    // 폴백: 명부 로드 실패 시 계약서에 등장한 영업사원 이름으로 구성
    const active = new Set();
    for (const r of rows) String(r.salesperson || '').split(/[,\/]/).forEach((n) => { n = n.trim(); if (n) active.add(n); });
    const nameShow = {};
    for (const e of employeeList) if (e.name) nameShow[e.name.trim()] = admShowroom(e.showroom);
    for (const r of rows) String(r.salesperson || '').split(/[,\/]/).forEach((n) => { n = n.trim(); if (n && !nameShow[n]) nameShow[n] = admShowroom(r.showroom); });
    for (const n of active) { const sh = nameShow[n] || '미지정'; (byShow[sh] = byShow[sh] || new Set()).add(n); }
  }
  const order = [...SHOWROOMS, ...Object.keys(byShow).filter((s) => !SHOWROOMS.includes(s))];
  let html = `<option value="">영업사원 전체</option>`;
  for (const sh of order) {
    if (!byShow[sh]) continue;
    const names = [...byShow[sh]].sort((a, b) => a.localeCompare(b, 'ko'));
    html += `<optgroup label="${esc(sh)}">` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('') + `</optgroup>`;
  }
  sel.innerHTML = html;
  sel.value = prev;
}

function setDateRange(from, to) {
  const f = document.getElementById('filter-from'); if (f) f.value = from;
  const t = document.getElementById('filter-to'); if (t) t.value = to;
}

function applyListFilters() {
  listShown = LIST_PAGE; // 필터·검색이 바뀌면 첫 페이지부터 다시 표시
  const q = (document.getElementById('search').value || '').toLowerCase().trim();
  const st = document.getElementById('filter-stage').value;
  const mo = document.getElementById('filter-month')?.value || '';
  const sr = document.getElementById('filter-showroom').value;
  const sp = document.getElementById('filter-sales').value;
  const pm = document.getElementById('filter-permit')?.value || '';
  const from = document.getElementById('filter-from')?.value || '';
  const to = document.getElementById('filter-to')?.value || '';
  let rows = listRows;
  if (st) rows = rows.filter((r) => stageOf(r) === st);
  if (from || to) {
    // 날짜(일자) 범위 필터 — 월 필터보다 우선
    rows = rows.filter((r) => { const d = rowDateStr(r).slice(0, 10); return !!d && (!from || d >= from) && (!to || d <= to); });
  } else if (mo) {
    rows = rows.filter((r) => rowDateStr(r).slice(0, 7) === mo);
  }
  if (sr) rows = rows.filter((r) => admShowroom(r.showroom) === sr); // 전시장 정규화 후 비교
  if (sp) rows = rows.filter((r) => String(r.salesperson || '').split(/[,\/]/).map((n) => n.trim()).includes(sp)); // 공동 계약도 포함
  if (pm) rows = rows.filter((r) => (r.permit_type || '') === pm); // 인허가 구분 필터
  if (q) {
    const qDigits = q.replace(/\D/g, ''); // 연락처 뒷번호 검색용 (숫자만)
    rows = rows.filter((r) => {
      const textHit = [r.client_name, r.site_address, r.contract_no, r.showroom, r.salesperson]
        .some((v) => (v || '').toLowerCase().includes(q));
      const phoneHit = qDigits && String(r.client_phone || '').replace(/\D/g, '').includes(qDigits);
      return textHit || phoneHit;
    });
  }
  // 정렬: 기본은 서버 순서(번호순·최신), 'date'면 계약일자 내림차순(샘플은 항상 맨 아래)
  const sortMode = document.getElementById('filter-sort')?.value || '';
  if (sortMode === 'date') {
    rows = rows.slice().sort((a, b) => {
      if (a.is_sample) return 1;
      if (b.is_sample) return -1;
      const da = a.contract_date || a.deposit_date || '';
      const db = b.contract_date || b.deposit_date || '';
      if (da !== db) return db.localeCompare(da); // 최신 계약일자 먼저
      return String(b.contract_no || '').localeCompare(String(a.contract_no || '')); // 동일 날짜는 번호 내림차순
    });
  }
  listFiltered = rows;
  renderListRows(rows);
}

// 현재 필터된 목록을 깔끔한 표로 인쇄
function printList() {
  const rows = (listFiltered || []).filter((r) => !r.is_sample);
  const box = document.getElementById('list-print');
  if (!box) return;
  if (!rows.length) { alert('인쇄할 계약이 없습니다.'); return; }
  // 적용된 필터 요약
  const selText = (id) => { const s = document.getElementById(id); return s && s.value ? s.options[s.selectedIndex].text : ''; };
  const q = (document.getElementById('search')?.value || '').trim();
  const parts = [];
  const pf = document.getElementById('filter-from')?.value || '', pt = document.getElementById('filter-to')?.value || '';
  if (pf || pt) parts.push(`${pf || '처음'} ~ ${pt || '오늘'}`);
  else if (selText('filter-month')) parts.push(selText('filter-month'));
  if (selText('filter-stage')) parts.push(selText('filter-stage'));
  if (selText('filter-showroom')) parts.push(selText('filter-showroom'));
  if (selText('filter-sales')) parts.push(selText('filter-sales'));
  if (selText('filter-permit')) parts.push(selText('filter-permit'));
  if (q) parts.push(`검색 "${q}"`);
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const permText = (r) => (r.permit_type === 'permit' ? '인허가' : r.permit_type === 'temporary' ? '가설축조' : '-');
  const dateText = (r) => {
    const contracted = CONTRACTED_STAGES.has(stageOf(r)) || !!r.deposit_date;
    const d = contracted ? (r.deposit_date || r.contract_date || '') : (r.contract_date || '');
    return d ? esc(d) + (contracted ? '' : ' (견적)') : '-';
  };
  const depText = (r) => {
    const contracted = CONTRACTED_STAGES.has(stageOf(r)) || !!r.deposit_date;
    const amt = contracted ? (r.deposit_amount || r.down_payment) : '';
    return fmtMan(amt) || '-';
  };
  const body = rows.map((r, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(r.contract_no || '-')}</td>
    <td>${esc(r.salesperson || '-')}</td>
    <td>${esc(r.client_name || '-')}</td>
    <td>${esc(r.site_address || '-')}</td>
    <td class="r">${fmtMan(r.total_amount) || '-'}</td>
    <td>${dateText(r)}</td>
    <td class="r">${depText(r)}</td>
    <td class="c">${permText(r)}</td>
    <td class="c">${esc(stageLabel(stageOf(r)))}</td>
  </tr>`).join('');
  box.innerHTML = `
    <div class="list-print-head">
      <div class="lp-title">㈜세움디자인하우징 · 계약 목록</div>
      <div class="lp-meta">${parts.length ? esc(parts.join(' · ')) + ' · ' : ''}총 ${rows.length}건 · 출력일 ${stamp}</div>
    </div>
    <table class="list-print-table">
      <thead><tr>
        <th>#</th><th>계약번호</th><th>영업사원</th><th>건축주</th><th>현장주소</th>
        <th class="r">제품합계(만원)</th><th>계약일자</th><th class="r">계약금(만원)</th><th>인허가</th><th>진행상태</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  window.print();
}

// 관리자만: 목록에서 전시장을 바로 바꿔 다른 전시장으로 넘기기
function canManageList() { return !authEnabled() || !!me?.isAdmin; }
// 관리자 페이지 접근: '관리자(admin)' 권한만 (마스터 제외). 개방모드는 전원.
function canSeeAdminPage() { return !authEnabled() || !!me?.isAdminPage; }
// 대표이사 서명(수정 승인·대표이사 승인) 가능 여부 — 관리자 페이지에서 체크한 직원
function canCeoSign() { return !authEnabled() || !!me?.canCeoSign; }
const CEO_SIGN_DENIED_MSG = '대표이사 서명 권한이 있는 사람만 서명할 수 있습니다.\n\n대표님과 상의 후 진행 바랍니다.';
function listShowroomSelect(r) {
  const v = r.showroom || '';
  const opts = [`<option value="" ${v ? '' : 'selected'}>- 미지정</option>`]
    .concat(SHOWROOMS.map((s) => `<option value="${esc(s)}" ${v === s ? 'selected' : ''}>${esc(s)}</option>`));
  if (v && !SHOWROOMS.includes(v)) opts.push(`<option value="${esc(v)}" selected>${esc(v)}</option>`); // 레거시 값 보존
  return `<select class="row-showroom" data-showroom-id="${r.id}" title="전시장 변경 → 그 전시장 직원에게 넘김">${opts.join('')}</select>`;
}
// 관리자: 계약 담당자(소유자)를 특정 직원으로 지정 → 그 직원에게 넘김
function rowOwnerSelect(r) {
  const cur = String(r.owner_email || '').toLowerCase();
  const opts = [`<option value="" ${cur ? '' : 'selected'}>- 담당 지정</option>`]
    .concat(employeeList.map((e) => `<option value="${esc(e.email)}" ${cur === e.email ? 'selected' : ''}>${esc(e.name || e.email)}${e.showroom ? ` (${esc(e.showroom)})` : ''}</option>`));
  if (cur && !employeeList.some((e) => e.email === cur)) opts.push(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`); // 목록에 없는 기존 담당자 보존
  return `<select class="row-owner" data-owner-id="${r.id}" title="담당자 지정 → 그 직원에게 넘김(그 직원이 보게 됨)">${opts.join('')}</select>`;
}

// 중복 고객 배지 — 같은 연락처가 다른 전시장 계약에도 있으면 표시(클릭하면 상세 팝업)
function dupBadge(r) {
  const d = r.dupes;
  if (!Array.isArray(d) || !d.length) return '';
  return ` <span class="dup-badge no-print" data-dup="${esc(JSON.stringify(d))}" data-name="${esc(r.client_name || '')}" title="클릭하면 다른 전시장 견적 이력 보기">🔁 타 전시장 (${d.length})</span>`;
}

// 중복 고객 상세 팝업 — 닫기 전까지 유지
function openDupDialog(name, dupes) {
  if (!Array.isArray(dupes) || !dupes.length) return;
  const overlay = document.createElement('div');
  overlay.className = 'sign-modal-overlay no-print';
  overlay.innerHTML = `
    <div class="sign-modal dup-modal" role="dialog" aria-modal="true" aria-label="다른 전시장 견적 이력">
      <div class="sign-modal-head"><h3>🔁 다른 전시장 견적 이력</h3><button class="sign-x" type="button" aria-label="닫기">✕</button></div>
      <div class="dup-body">
        <p class="dup-sub muted small"><b>${esc(name || '이 고객')}</b> — 같은 연락처로 다른 전시장에서 받은 견적입니다.</p>
        <ul class="dup-list">${dupes.map((x) => `<li>
          <span class="dup-sr">${esc(x.showroom || '-')}</span>
          <span class="dup-mid">${esc(x.salesperson || '-')}</span>
          <span class="dup-dt">${esc(x.date || '-')}</span>
        </li>`).join('')}</ul>
      </div>
      <div class="sign-modal-actions"><span class="grow"></span><button class="btn primary" data-act="close" type="button">확인</button></div>
    </div>`;
  document.body.appendChild(overlay);
  const done = () => { overlay.remove(); window.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  window.addEventListener('keydown', onKey);
  overlay.querySelector('.sign-x').onclick = done;
  overlay.querySelector('[data-act="close"]').onclick = done;
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) done(); });
}

// 오늘 날짜 YYYY-MM-DD
function todayYmd() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
// 결제(입금) 관리 — 계약금·중도금·잔금 각각 1차/2차, 회차별 결제수단 혼합(계좌이체+카드 등) 지원
const PAY_METHODS = ['계좌이체', '카드', '현금'];
const PAY_BUCKETS = [
  { key: 'down', label: '계약금' },
];

function depNum(x) { return Number(String(x ?? '').replace(/[^\d.]/g, '')) || 0; }

// 계약서 결제 스케줄(amounts) → 각 결제 기준 금액(만원)
function expectedPayments(a = {}) {
  return {
    down: depNum(a.downPayment),
    interim: depNum(a.interim1) + depNum(a.interim2) + depNum(a.interim3),
    final: depNum(a.balance),
  };
}

// 한 버킷(계약금 등)의 받은 합계
function bucketReceived(bucket = {}) {
  return (bucket.rounds || []).reduce((s, r) => s + (r.entries || []).reduce((a, e) => a + depNum(e.amount), 0), 0);
}
// 이력의 '계약금 추가금'(기존 '추가금') 합계 — 삭제된 항목 제외
function historyDepositExtra(contract) {
  return (contract?.history || [])
    .filter((h) => h && !h.deleted && (h.kind === '계약금 추가금' || h.kind === '추가금'))
    .reduce((a, h) => a + depNum(h.amount), 0);
}

// 기존 deposit → 장부(ledger) 구조로 정규화(구버전 {amount,date,method} 자동 이전)
function toLedger(dep = {}) {
  const mk = (b) => ({ rounds: (b && Array.isArray(b.rounds) ? b.rounds : []).map((r) => ({ date: r.date || '', entries: (r.entries || []).map((e) => ({ method: e.method || '', amount: e.amount ?? '' })) })) });
  const L = dep.ledger || {};
  const out = { down: mk(L.down), interim: mk(L.interim), final: mk(L.final) };
  // 구버전(장부 없이 계약금 단일값)만 있으면 계약금 1차로 이전
  if (!out.down.rounds.length && (String(dep.amount || '').trim() || dep.date || dep.method)) {
    out.down.rounds = [{ date: dep.date || '', entries: [{ method: dep.method || '', amount: dep.amount ?? '' }] }];
  }
  // 각 버킷 최소 1회차 보장(신규 회차는 오늘 날짜 기본값 — 금액 없으면 저장 시 정리됨)
  for (const b of PAY_BUCKETS) if (!out[b.key].rounds.length) out[b.key].rounds = [{ date: todayYmd(), entries: [{ method: '', amount: '' }] }];
  return out;
}

function openPaymentDialog({ expected = {}, initial = {}, extra = 0, onSave, onCancel } = {}) {
  const extraDown = depNum(extra); // 이력의 '계약금 추가금' 합계 (계약금 받음액에 합산)
  const state = toLedger(initial);
  const overlay = document.createElement('div');
  overlay.className = 'sign-modal-overlay no-print';
  overlay.innerHTML = `
    <div class="sign-modal pay-modal" role="dialog" aria-modal="true" aria-label="결제 입금 정보">
      <div class="sign-modal-head"><h3>계약금 입금 정보</h3><button class="sign-x" type="button" aria-label="닫기">✕</button></div>
      <p class="dep-note">받은 <b>계약금</b>을 입력하세요. 한 번에 다 받으면 <b>1차</b>만, 나눠 받으면 <b>+ 2차 추가</b>. 한 회차에 계좌이체+카드처럼 나눠 받으면 <b>+ 수단 추가</b>로 여러 줄을 넣습니다.</p>
      <div class="pay-body"></div>
      <div class="sign-modal-actions"><span class="grow"></span>
        <button class="btn" data-act="cancel" type="button">취소</button>
        <button class="btn primary" data-act="save" type="button">저장</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const body = overlay.querySelector('.pay-body');

  // 화면 입력값 → state 반영(구조 변경 전 호출)
  const sync = () => {
    body.querySelectorAll('.pay-amt').forEach((inp) => { const { b, r, e } = inp.dataset; state[b].rounds[+r].entries[+e].amount = inp.value.trim(); });
    body.querySelectorAll('.pay-method').forEach((sel) => { const { b, r, e } = sel.dataset; state[b].rounds[+r].entries[+e].method = sel.value; });
    body.querySelectorAll('.pay-date').forEach((inp) => { const { b, r } = inp.dataset; state[b].rounds[+r].date = inp.value; });
  };

  // 받은 합계/부족액 표시만 갱신(포커스 유지)
  const refreshTotals = () => {
    sync();
    body.querySelectorAll('.pay-bucket').forEach((sec, i) => {
      const b = PAY_BUCKETS[i];
      const exp = depNum(expected[b.key]);
      const ex = b.key === 'down' ? extraDown : 0;
      const got = bucketReceived(state[b.key]) + ex;
      const short = exp > 0 && got < exp;
      const gotEl = sec.querySelector('.pay-got');
      if (gotEl) { gotEl.className = `pay-got ${short ? 'short' : (got > 0 ? 'ok' : '')}`; gotEl.textContent = `받음 ${fmtMan(got) || 0}만${short ? ` · ${fmtMan(exp - got)}만 부족` : ''}`; }
    });
  };

  const render = () => {
    body.innerHTML = PAY_BUCKETS.map((b) => {
      const bk = state[b.key];
      const exp = depNum(expected[b.key]);
      const ex = b.key === 'down' ? extraDown : 0;
      const got = bucketReceived(bk) + ex;
      const short = exp > 0 && got < exp;
      const roundsHtml = bk.rounds.map((r, ri) => {
        const entries = r.entries.map((e, ei) => `
          <div class="pay-line">
            <input class="dep-input pay-amt" data-b="${b.key}" data-r="${ri}" data-e="${ei}" type="text" inputmode="numeric" value="${esc(e.amount ?? '')}" placeholder="금액(만원)" />
            <select class="dep-input pay-method" data-b="${b.key}" data-r="${ri}" data-e="${ei}">
              <option value="">수단</option>
              ${PAY_METHODS.map((m) => `<option value="${m}" ${e.method === m ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            ${r.entries.length > 1 ? `<button type="button" class="pay-del-line" data-b="${b.key}" data-r="${ri}" data-e="${ei}" title="이 줄 삭제">✕</button>` : '<span class="pay-line-sp"></span>'}
          </div>`).join('');
        return `
          <div class="pay-round">
            <div class="pay-round-head">
              <span class="pay-round-no">${ri + 1}차</span>
              <input class="dep-input pay-date" data-b="${b.key}" data-r="${ri}" type="date" value="${esc(r.date || '')}" />
              ${bk.rounds.length > 1 ? `<button type="button" class="pay-del-round" data-b="${b.key}" data-r="${ri}" title="${ri + 1}차 삭제">회차 삭제</button>` : ''}
            </div>
            ${entries}
            <button type="button" class="pay-add-line" data-b="${b.key}" data-r="${ri}">+ 수단 추가</button>
          </div>`;
      }).join('');
      return `
        <section class="pay-bucket">
          <div class="pay-bucket-head">
            <b>${b.label}</b>
            ${exp > 0 ? `<span class="pay-exp">계약서 ${fmtMan(exp)}만</span>` : ''}
            <span class="pay-got ${short ? 'short' : (got > 0 ? 'ok' : '')}">받음 ${fmtMan(got) || 0}만${short ? ` · ${fmtMan(exp - got)}만 부족` : ''}</span>
          </div>
          ${ex ? `<div class="pay-extra-note">↳ 이력 ‘계약금 추가금’ ${fmtMan(ex)}만 포함 (아래 금액 + 추가금)</div>` : ''}
          ${roundsHtml}
          ${bk.rounds.length < 2 ? `<button type="button" class="pay-add-round" data-b="${b.key}">+ 2차 추가</button>` : ''}
        </section>`;
    }).join('');
    wire();
  };

  const wire = () => {
    body.querySelectorAll('.pay-amt').forEach((inp) => inp.addEventListener('input', () => { inp.value = inp.value.replace(/[^\d.,]/g, ''); refreshTotals(); }));
    body.querySelectorAll('.pay-method').forEach((sel) => sel.addEventListener('change', refreshTotals));
    body.querySelectorAll('.pay-add-line').forEach((btn) => btn.onclick = () => { sync(); const { b, r } = btn.dataset; state[b].rounds[+r].entries.push({ method: '', amount: '' }); render(); });
    body.querySelectorAll('.pay-del-line').forEach((btn) => btn.onclick = () => { sync(); const { b, r, e } = btn.dataset; state[b].rounds[+r].entries.splice(+e, 1); render(); });
    body.querySelectorAll('.pay-add-round').forEach((btn) => btn.onclick = () => { sync(); const { b } = btn.dataset; state[b].rounds.push({ date: todayYmd(), entries: [{ method: '', amount: '' }] }); render(); });
    body.querySelectorAll('.pay-del-round').forEach((btn) => btn.onclick = () => { sync(); const { b, r } = btn.dataset; state[b].rounds.splice(+r, 1); render(); });
  };

  render();

  let settled = false;
  const done = (result) => {
    if (settled) return; settled = true;
    window.removeEventListener('keydown', onKey);
    overlay.remove();
    if (result) onSave?.(result); else onCancel?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') done(null); };
  window.addEventListener('keydown', onKey);
  overlay.querySelector('.sign-x').onclick = () => done(null);
  overlay.querySelector('[data-act="cancel"]').onclick = () => done(null);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) done(null); });
  overlay.querySelector('[data-act="save"]').onclick = () => {
    sync();
    // 금액 있는 줄은 결제수단 필수
    for (const b of PAY_BUCKETS) for (const r of state[b.key].rounds) for (const e of r.entries) {
      if (depNum(e.amount) > 0 && !e.method) { alert(`${b.label}: 금액을 입력한 줄은 결제수단(계좌이체/카드/현금)을 선택해 주세요.`); return; }
    }
    // 빈 줄·빈 회차 정리
    const clean = {};
    for (const b of PAY_BUCKETS) {
      clean[b.key] = { rounds: state[b.key].rounds
        .map((r) => ({ date: r.date || '', entries: r.entries.filter((e) => depNum(e.amount) > 0 || e.method).map((e) => ({ method: e.method || '', amount: e.amount || '' })) }))
        .filter((r) => r.entries.length) };
    }
    const downRounds = clean.down.rounds;
    const downTotal = bucketReceived(clean.down);
    if (downTotal <= 0) { alert('계약금 입금액을 입력해 주세요.\n아직 계약금을 받지 않았다면 [취소] 후 진행상태를 ‘계약금 대기’로 변경해 주세요.'); return; }
    const methods = [...new Set(downRounds.flatMap((r) => r.entries.map((e) => e.method).filter(Boolean)))];
    done({
      amount: String(downTotal),          // 계약금 총 수령액(목록·관리자 호환)
      date: downRounds[0]?.date || '',     // 계약금 1차 입금일
      method: methods.join('·'),           // 계약금 결제수단 요약
      ledger: clean,                       // 계약금·중도금·잔금 전체 장부
      at: new Date().toISOString(),
    });
  };
  setTimeout(() => body.querySelector('.pay-amt')?.focus(), 0);
}

// 계약 단계로 넘어간(입금된) 건인지 — 이 경우 날짜는 '계약금 입금일'
const CONTRACTED_STAGES = new Set(['completed', 'design_3d', 'production', 'installing', 'delivered']);
// 목록 날짜 칸: 계약된 건은 입금일(=계약일)+받은 계약금, 견적 단계 건은 견적일(견적 표시)
function listDateCell(r) {
  const contracted = CONTRACTED_STAGES.has(stageOf(r)) || !!r.deposit_date;
  if (!contracted) {
    const q = r.contract_date || '';
    return q ? `${esc(q)} <span class="quote-tag" title="견적 단계 (계약금 입금 전)">견적</span>` : '-';
  }
  const d = r.deposit_date || r.contract_date || '';
  return d ? esc(d) : '-';
}

// 계약금 열 — 받은 계약금 금액(만원)
// 계약완료 처리 시 입력한 금액(deposit_amount)이 있으면 우선, 없으면 본문 계약금(downPayment)으로 대체
function listDepositCell(r) {
  const contracted = CONTRACTED_STAGES.has(stageOf(r)) || !!r.deposit_date;
  if (!contracted) return '<span class="muted small">—</span>';
  const base = depNum(r.deposit_amount);          // 입금창에서 받은 계약금
  const extra = depNum(r.deposit_extra);          // 이력의 '계약금 추가금' 합계
  const received = base + extra;                  // 실제 받은 계약금 합계
  const hasExplicit = base > 0 || extra > 0;
  const amt = received > 0 ? received : depNum(r.down_payment);
  if (!amt) return '<span class="muted small">—</span>';
  const shown = fmtMan(amt) || esc(String(amt));
  // 실제 받은 계약금(received)을 계약서상 계약금(down_payment)과 비교 → 부족/초과 표시
  const expected = depNum(r.down_payment);
  let diffTag = '';
  if (hasExplicit && expected > 0) {
    if (received < expected) diffTag = ` <span class="dep-short" title="계약서 계약금 ${fmtMan(expected)}만 대비 부족">${fmtMan(expected - received)}만 부족</span>`;
    else if (received > expected) diffTag = ` <span class="dep-over" title="계약서 계약금 ${fmtMan(expected)}만 대비 초과">${fmtMan(received - expected)}만 초과</span>`;
  }
  const extraTitle = extra ? ` (입금 ${fmtMan(base)}만 + 추가금 ${fmtMan(extra)}만)` : '';
  return `<button type="button" class="dep-mini dep-btn" data-deposit-id="${r.id}" title="클릭하면 계약금 입금 정보 수정${extraTitle}">💰${shown}</button>${diffTag}`;
}

// 인허가 열 — 계약서에서 선택한 인허가 구분 (permit=준공용/인허가, temporary=가설축조신고, 미선택=—)
function listPermitCell(r) {
  const v = r.permit_type;
  if (v === 'permit') return '<span class="permit-badge yes" title="주택 — 준공용 인허가">인허가</span>';
  if (v === 'temporary') return '<span class="permit-badge no" title="컨테이너·체류형쉼터 — 가설건축물축조신고">가설축조</span>';
  return '<span class="muted small">—</span>';
}

function renderListRows(rows) {
  const body = document.getElementById('list-body');
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="${listCols()}" class="muted center">조건에 맞는 계약서가 없습니다.</td></tr>`;
    return;
  }
  // 렌더 페이지네이션: 표시 중인 수만큼만 DOM 생성(데이터는 전부 로드됨 → 검색·정렬은 전체 대상)
  const shown = rows.slice(0, listShown);
  const moreCount = rows.length - shown.length;
  body.innerHTML = shown.map((r) => `
    <tr data-id="${r.id}" class="row">
      <td>${esc(r.contract_no || '-')}</td>
      <td>${esc(r.salesperson || '-')}</td>
      <td>${esc(r.client_name || '-')}${r.client_phone ? ` <span class="client-phone">${esc(r.client_phone)}</span>` : ''}${dupBadge(r)}</td>
      <td>${r.model_name ? `<span class="list-model">${esc(r.model_name)}</span>` : '<span class="muted">—</span>'}</td>
      <td class="ellipsis">${esc(r.site_address || '-')}</td>
      <td class="right">${fmtMan(r.total_amount) || '-'}</td>
      <td>${listDateCell(r)}</td>
      <td class="right">${listDepositCell(r)}</td>
      <td class="center">${r.is_sample ? '' : listPermitCell(r)}</td>
      <td class="center">${r.is_sample ? '' : (Number(r.id_count) > 0
        ? `<span class="id-badge" title="신분증 ${Number(r.id_count)}매 첨부됨">📎 ${Number(r.id_count)}</span>`
        : '<span class="muted small">—</span>')}</td>
      <td class="center">${r.is_sample ? '' : (Number(r.drawing_count) > 0
        ? `<span class="dw-badge" title="협의도면 ${Number(r.drawing_count)}건 첨부됨">📐 ${Number(r.drawing_count)}</span>`
        : '<span class="muted small">—</span>')}</td>
      <td>${r.is_sample
        ? '<span class="badge">샘플</span>'
        : `<select class="row-stage stage-${stageOf(r)}" data-stage-id="${r.id}" title="진행상태 변경">
            ${STAGES.filter((s) => !s.hidden || s.key === stageOf(r)).map((s) => `<option value="${s.key}" ${stageOf(r) === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
          </select>${(CONTRACTED_STAGES.has(stageOf(r)) || r.locked_once) ? ' <span class="lock" title="계약완료 — 수정 잠금(대표이사 서명 후 수정 가능)">🔒</span>' : ''}${stageLogHtml(r)}`}</td>
      <td>${r.is_sample ? '' : (r.approval_at
        ? `<button class="row-approve approved" data-approve-id="${r.id}" title="${esc(fmtSignDate(r.approval_at))} 승인됨 · 다시 서명">✅ 승인됨</button>`
        : `<button class="row-approve" data-approve-id="${r.id}" title="대표이사 승인 전자서명">✎ 승인</button>`)}</td>
      ${canManageList() ? `<td>${r.is_sample ? '' : rowOwnerSelect(r)}</td>` : ''}
      <td class="memo-cell">${r.is_sample ? '' : `<input class="row-memo" data-memo-id="${r.id}" value="${esc(r.memo || '')}" placeholder="메모..." title="직원 메모 · 입력 후 다른 곳을 클릭하면 저장됩니다" />`}</td>
      <td class="design-cell">${r.is_sample ? '' : designAssigneeSelect(r)}</td>
      <td class="design-cell">${r.is_sample ? '' : designSelect(r)}</td>
      <td class="muted small">${esc((r.updated_at || '').slice(0, 16))}</td>
      <td>${r.is_sample ? '' : `<button class="btn tiny danger" data-del="${r.id}">삭제</button>`}</td>
    </tr>`).join('')
    + (moreCount > 0 ? `<tr class="list-more-row no-print"><td colspan="${listCols()}" class="center"><button class="btn" id="list-more">⬇ 남은 ${moreCount}건 더 보기 (현재 ${shown.length}건 표시)</button></td></tr>` : '');

  const moreBtn = document.getElementById('list-more');
  if (moreBtn) moreBtn.onclick = () => { listShown += LIST_PAGE; renderListRows(rows); };

  body.querySelectorAll('.row').forEach((tr) => {
    tr.onclick = (e) => {
      if (e.target.dataset.del || e.target.closest('.row-stage') || e.target.closest('.row-approve') || e.target.closest('.row-memo') || e.target.closest('.row-design') || e.target.closest('.row-assignee') || e.target.closest('.row-showroom') || e.target.closest('.row-owner') || e.target.closest('.dup-badge') || e.target.closest('.dep-btn')) return; // 인라인 조작은 행 이동 제외
      go(`#/edit/${tr.dataset.id}`);
    };
  });
  // 계약금 배지: 클릭하면 계약금 입금 정보 창만 바로 열기(편집기 안 열림)
  body.querySelectorAll('.dep-btn').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const id = btn.dataset.depositId;
      const cached = listRows.find((r) => String(r.id) === String(id));
      btn.disabled = true;
      let rec;
      try { rec = await api.get(id); }
      catch (err) { alert('계약 정보를 불러오지 못했습니다: ' + err.message); btn.disabled = false; return; }
      btn.disabled = false;
      openPaymentDialog({
        expected: expectedPayments(rec.data?.amounts),
        initial: rec.data?.deposit || {},
        extra: historyDepositExtra(rec.data),
        onSave: async (dep) => {
          try {
            const fresh = await api.get(id);
            const data = fresh.data || {};
            data.deposit = dep;
            await api.update(id, data);
            if (cached) { cached.deposit_amount = dep.amount || null; cached.deposit_date = dep.date || null; }
            applyListFilters();
          } catch (err) { alert('계약금 저장 실패: ' + err.message); }
        },
      });
    };
  });
  // 중복 고객 배지: 클릭하면 상세 팝업
  body.querySelectorAll('.dup-badge').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      let dupes = [];
      try { dupes = JSON.parse(b.dataset.dup || '[]'); } catch { dupes = []; }
      openDupDialog(b.dataset.name || '', dupes);
    };
  });
  // 직원 메모: 목록에서 바로 입력 (엔터 또는 포커스 아웃 시 저장, Esc는 취소)
  body.querySelectorAll('.row-memo').forEach((inp) => {
    inp.onclick = (e) => e.stopPropagation();
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }          // 엔터 → 저장(blur가 onchange 유발)
      else if (e.key === 'Escape') {                                       // Esc → 원래 값으로 되돌리고 취소
        const cached = listRows.find((r) => String(r.id) === String(inp.dataset.memoId));
        inp.value = cached ? (cached.memo || '') : '';
        inp.blur();
      }
    };
    inp.onchange = async () => {
      const id = inp.dataset.memoId;
      const val = inp.value;
      inp.disabled = true;
      inp.classList.remove('saved');
      try {
        const rec = await api.get(id);
        const data = rec.data || {};
        data.memo = val;
        await api.update(id, data);
        const cached = listRows.find((r) => String(r.id) === String(id));
        if (cached) cached.memo = val;
        inp.classList.add('saved'); // 저장 표시(잠깐 초록 테두리)
        setTimeout(() => inp.classList.remove('saved'), 1200);
      } catch (err) {
        alert('메모 저장 실패: ' + err.message);
      } finally {
        inp.disabled = false;
      }
    };
  });
  // 설계 진행 상태: 설계OS와 공유테이블로 연동(계약 id 기준). 목록에서 바로 변경
  body.querySelectorAll('.row-design').forEach((sel) => {
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = async (e) => {
      e.stopPropagation();
      const id = sel.dataset.designId;
      const val = sel.value;
      if (!id) { alert('계약 id가 없어 설계 상태를 저장할 수 없습니다.'); return; }
      sel.disabled = true;
      try {
        await api.setDesignStatus(id, val);
        const cached = listRows.find((r) => String(r.id) === String(id));
        if (cached) cached.design_status = val;
        await loadList(); // 변경 이력(누가·언제)까지 최신 상태로 다시 표시
      } catch (err) {
        alert('설계 진행 상태 저장 실패: ' + err.message);
        sel.disabled = false;
      }
    };
  });
  // 설계 상태 변경 이력 삭제(관리자만): ✕
  body.querySelectorAll('.design-log-del').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const logId = btn.dataset.logId;
      if (!logId) return;
      if (!confirm('이 변경 기록을 삭제할까요?')) return;
      btn.disabled = true;
      try {
        await api.deleteDesignLog(logId);
        for (const r of listRows) if (Array.isArray(r.design_log)) r.design_log = r.design_log.filter((x) => String(x.id) !== String(logId));
        applyListFilters();
      } catch (err) {
        alert('이력 삭제 실패: ' + err.message);
        btn.disabled = false;
      }
    };
  });
  // 진행상태 변경 이력 삭제(관리자만): ✕
  body.querySelectorAll('.stage-log-del').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const logId = btn.dataset.logId;
      if (!logId) return;
      if (!confirm('이 변경 기록을 삭제할까요?')) return;
      btn.disabled = true;
      try {
        await api.deleteStageLog(logId);
        for (const r of listRows) if (Array.isArray(r.stage_log)) r.stage_log = r.stage_log.filter((x) => String(x.id) !== String(logId));
        applyListFilters();
      } catch (err) {
        alert('이력 삭제 실패: ' + err.message);
        btn.disabled = false;
      }
    };
  });
  // 설계 담당: 설계OS와 공유테이블로 연동(계약 id 기준). 목록에서 바로 변경
  body.querySelectorAll('.row-assignee').forEach((sel) => {
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = async (e) => {
      e.stopPropagation();
      const id = sel.dataset.assigneeId;
      const val = sel.value;
      if (!id) { alert('계약 id가 없어 설계 담당을 저장할 수 없습니다.'); return; }
      sel.disabled = true;
      try {
        await api.setDesignAssignee(id, val);
        const cached = listRows.find((r) => String(r.id) === String(id));
        if (cached) cached.design_assignee = val;
      } catch (err) {
        alert('설계 담당 저장 실패: ' + err.message);
      } finally {
        sel.disabled = false;
      }
    };
  });
  // 대표이사 승인: 목록에서 바로 전자서명 결재 (이미 승인된 건은 기존 서명을 미리보기로 띄워 수정 가능)
  body.querySelectorAll('.row-approve').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (!canCeoSign()) { alert(CEO_SIGN_DENIED_MSG); return; } // 대표이사 서명 권한자만
      const id = btn.dataset.approveId;
      btn.disabled = true;
      let rec;
      try {
        rec = await api.get(id); // 기존 승인 서명 이미지를 가져와 미리보기
      } catch (err) {
        alert('불러오기 실패: ' + err.message);
        btn.disabled = false;
        return;
      }
      btn.disabled = false;
      const data = rec.data || {};
      const existing = data.signatures?.approval?.image || '';
      openSignaturePad({
        title: existing ? '대표이사 승인 — 서명 수정' : '대표이사 승인 전자서명',
        initial: existing,
        onSave: async (dataUrl) => {
          btn.disabled = true;
          try {
            data.signatures = data.signatures || {};
            data.signatures.approval = dataUrl
              ? { image: dataUrl, signedAt: new Date().toISOString(), agent: navigator.userAgent }
              : { image: '', signedAt: '', agent: '' }; // 빈 서명이면 승인 취소
            await api.update(id, data);
            loadList();
          } catch (err) {
            alert('승인 저장 실패: ' + err.message);
            btn.disabled = false;
          }
        },
      });
    };
  });
  // 진행상태: 목록에서 바로 변경 (계약서를 열지 않아도 됨)
  body.querySelectorAll('.row-stage').forEach((sel) => {
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = async (e) => {
      e.stopPropagation();
      const id = sel.dataset.stageId;
      const stage = sel.value;
      const cached = listRows.find((r) => String(r.id) === String(id));
      const prevStage = cached ? stageOf(cached) : '';
      const applyStage = async ({ deposit, clearDeposit } = {}) => {
        sel.disabled = true;
        try {
          const rec = await api.get(id);
          const data = rec.data || {};
          data.stage = stage;
          if (deposit) data.deposit = deposit;
          if (clearDeposit) data.deposit = {}; // 계약금 환불 → 표시 제거
          // 계약완료 → 자동 확정(봉인): 영업사원이 임의로 본문 수정 못하게 잠금
          if (stage === 'completed' && data.status !== 'confirmed') {
            data.status = 'confirmed';
            data.lockedOnce = true; // 완료 이력 — 되돌려도 잠금 유지
            data.integrity = { hash: '', sealedAt: new Date().toISOString(), agent: navigator.userAgent };
            data.integrity.hash = await computeIntegrityHash(data);
          }
          await api.update(id, data);
          sel.className = `row-stage stage-${stage}`; // 색상 갱신
          if (cached) {
            cached.stage = stage; // 캐시 동기화 (필터 정확도)
            if (deposit) { cached.deposit_amount = deposit.amount || null; cached.deposit_date = deposit.date || null; }
            if (clearDeposit) { cached.deposit_date = null; cached.deposit_amount = null; }
          }
          await loadList(); // 진행상태 변경 이력(누가·언제)까지 최신으로 다시 표시
        } catch (err) {
          alert('진행상태 변경 실패: ' + err.message);
          loadList();
        } finally {
          sel.disabled = false;
        }
      };
      // '계약완료'로 바꿀 때 결제(입금) 정보 입력받기 (취소 시 원복)
      if (stage === 'completed') {
        sel.disabled = true;
        let rec;
        try { rec = await api.get(id); }
        catch (err) { alert('계약 정보를 불러오지 못했습니다: ' + err.message); sel.value = prevStage; sel.className = `row-stage stage-${prevStage}`; sel.disabled = false; return; }
        sel.disabled = false;
        openPaymentDialog({
          expected: expectedPayments(rec.data?.amounts),
          initial: rec.data?.deposit || {},
          extra: historyDepositExtra(rec.data),
          onSave: (dep) => applyStage({ deposit: dep }),
          onCancel: () => { sel.value = prevStage; sel.className = `row-stage stage-${prevStage}`; },
        });
        return;
      }
      // 계약금이 있는데 비계약(협의중·취소 등) 상태로 되돌리면 환불 여부 확인
      const hadDeposit = cached && (String(cached.deposit_amount || '').trim() || cached.deposit_date);
      if (hadDeposit && !CONTRACTED_STAGES.has(stage)) {
        const refunded = confirm('이 계약은 받은 계약금이 있습니다.\n계약금을 돌려주셨나요?\n\n[확인] 환불함 → 계약금 표시를 지웁니다\n[취소] 유지');
        applyStage({ clearDeposit: refunded });
        return;
      }
      applyStage();
    };
  });
  // 전시장 인라인 변경 (관리자): 다른 전시장으로 넘기기
  body.querySelectorAll('.row-showroom').forEach((sel) => {
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = async () => {
      const id = sel.dataset.showroomId;
      const val = sel.value;
      sel.disabled = true;
      try {
        const rec = await api.get(id);
        const data = rec.data || {};
        data.showroom = val;
        await api.update(id, data);
        const cached = listRows.find((r) => String(r.id) === String(id));
        if (cached) cached.showroom = val; // 캐시 동기화
      } catch (err) {
        alert('전시장 변경 실패: ' + err.message);
        loadList();
      } finally {
        sel.disabled = false;
      }
    };
  });
  // 담당자 지정 (관리자): 계약 소유자를 특정 직원으로 → 그 직원에게 넘김
  body.querySelectorAll('.row-owner').forEach((sel) => {
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = async () => {
      const id = sel.dataset.ownerId;
      const email = sel.value;
      const emp = employeeList.find((e) => e.email === email);
      sel.disabled = true;
      try {
        const rec = await api.get(id);
        const data = rec.data || {};
        data.ownerEmail = email;
        data.ownerName = emp?.name || '';
        await api.update(id, data);
        const cached = listRows.find((r) => String(r.id) === String(id));
        if (cached) cached.owner_email = email; // 캐시 동기화
      } catch (err) {
        alert('담당자 지정 실패: ' + err.message);
        loadList();
      } finally {
        sel.disabled = false;
      }
    };
  });
  body.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('이 계약서를 휴지통으로 보낼까요?\n휴지통에서 다시 복원할 수 있습니다.')) return;
      b.disabled = true;
      try {
        const rec = await api.get(b.dataset.del); // 소프트 삭제: 본문에 삭제표시만 남기고 보관
        const data = rec.data || {};
        data.deletedAt = new Date().toISOString();
        await api.update(b.dataset.del, data);
        loadList();
      } catch (err) {
        alert('삭제 실패: ' + err.message);
        b.disabled = false;
      }
    };
  });
}

// ---------- 관리자 통계 페이지 (관리자 전용) ----------
let adminRows = [];
let adminEmps = [];
let adminTargets = {}; // { 영업사원: { count, amount(만) } } — 월 목표(이 기기 저장)
function loadTargets() { try { return JSON.parse(localStorage.getItem('seum_admin_targets') || '{}'); } catch { return {}; } }
function saveTargets() { try { localStorage.setItem('seum_admin_targets', JSON.stringify(adminTargets)); } catch { /* 저장 실패 무시 */ } }
function achHtml(actual, target) {
  if (!target) return '<span class="muted">·</span>';
  const p = Math.round(actual / target * 100);
  const cls = p >= 100 ? 'ok' : (p >= 70 ? 'warn' : 'danger');
  return `<b class="ach-${cls}">${p}%</b>`;
}
// 계약완료(및 이후) 단계이면서 아직 확정 안 된 건을 모두 확정(봉인) — 관리자 일괄 처리
async function bulkConfirmCompleted() {
  let rows;
  try { rows = await api.list(''); } catch (err) { alert('목록을 불러오지 못했습니다: ' + err.message); return; }
  const targets = rows.filter((r) => !r.is_sample && CONTRACTED_STAGES.has(stageOf(r)) && r.status !== 'confirmed');
  if (!targets.length) { alert('이미 모든 계약완료 건이 확정되어 있습니다.'); return; }
  if (!confirm(`계약완료 건 ${targets.length}건을 모두 확정(봉인) 처리할까요?\n\n확정 후에는 영업사원이 수정할 수 없고, 대표 전자서명을 받아야 수정할 수 있습니다.`)) return;
  const btn = document.getElementById('adm-bulk-confirm');
  if (btn) btn.disabled = true;
  let done = 0, fail = 0;
  const fails = [];
  for (const r of targets) {
    try {
      const rec = await api.get(r.id);
      const data = rec.data || {};
      try { normalizeContract(data); } catch { /* 정규화 실패해도 확정은 진행 */ }
      try { recalc(data, { reprice: false }); } catch { /* 재계산 실패해도 확정은 진행 */ }
      data.status = 'confirmed';
      data.lockedOnce = true; // 완료 이력 — 되돌려도 잠금 유지
      data.integrity = { hash: '', sealedAt: new Date().toISOString(), agent: navigator.userAgent };
      try { data.integrity.hash = await computeIntegrityHash(data); } catch { data.integrity.hash = ''; }
      await api.update(r.id, data);
      done += 1;
    } catch (err) { fail += 1; fails.push(`${r.contract_no || r.id}: ${err.message}`); }
    if (btn) btn.textContent = `처리 중… (${done + fail}/${targets.length})`;
  }
  if (btn) { btn.disabled = false; btn.textContent = '🔒 계약완료 일괄 확정'; }
  alert(`일괄 확정 완료\n\n· 확정 ${done}건${fail ? `\n· 실패 ${fail}건\n\n${fails.slice(0, 10).join('\n')}` : ''}`);
}

async function renderAdmin() {
  if (!canSeeAdminPage()) return go('#/'); // 관리자(admin) 외 접근 차단 (마스터 제외)
  current = null; currentId = null; dirty = false;
  app.innerHTML = `
    <div class="topbar no-print">
      <div class="brand"><span class="logo">SEUM</span> 관리자 페이지 <small>계약 통계 · KPI</small></div>
      <div class="actions">
        <select id="adm-month" class="filter-sel" title="조회할 월 선택"></select>
        <span class="date-range no-print" title="날짜(일자) 범위로 조회">
          <input type="date" id="adm-from" class="filter-date" />
          <span class="date-sep">~</span>
          <input type="date" id="adm-to" class="filter-date" />
          <button type="button" id="adm-date-clear" class="date-clear" title="날짜 초기화">✕</button>
        </span>
        <button class="btn" id="adm-print-btn" title="이 통계를 인쇄 / PDF">🖨 인쇄</button>
        <button class="btn" id="adm-bulk-confirm" title="계약완료 건을 모두 확정(봉인) 처리">🔒 계약완료 일괄 확정</button>
        <button class="btn" id="back-btn">← 목록으로</button>
        ${accountChip()}
      </div>
    </div>
    <div class="admin-wrap" id="admin-wrap">
      <p class="muted center" style="padding:48px">불러오는 중…</p>
    </div>`;
  document.getElementById('back-btn').onclick = () => go('#/');
  document.getElementById('adm-print-btn').onclick = () => window.print();
  document.getElementById('adm-bulk-confirm').onclick = bulkConfirmCompleted;
  bindAccount(app);
  try {
    adminRows = (await api.list('')).filter((r) => !r.is_sample);
    try { adminEmps = await api.employees(); } catch { adminEmps = []; } // 세움os 직원 명부(전시장 소속)
    adminTargets = loadTargets();
  } catch (err) {
    document.getElementById('admin-wrap').innerHTML = `<p class="center danger" style="padding:40px">통계를 불러오지 못했습니다: ${esc(err.message)}</p>`;
    return;
  }
  // 레이아웃: 좌측 사이드바 메뉴 + 우측 내용(선택한 메뉴에 따라 전환)
  document.getElementById('admin-wrap').innerHTML = `
    <div class="admin-layout">
      <nav class="admin-side no-print">
        <button type="button" class="adm-nav active" data-view="kpi">📊 계약 통계·KPI</button>
        <button type="button" class="adm-nav" data-view="perm">👁 권한 관리</button>
        <button type="button" class="adm-nav" data-view="login">🔑 로그인 기록</button>
        <button type="button" class="adm-nav" data-view="activity">📝 활동 기록</button>
      </nav>
      <div class="admin-main" id="admin-main"></div>
    </div>`;
  document.querySelectorAll('.adm-nav').forEach((b) => b.onclick = () => {
    document.querySelectorAll('.adm-nav').forEach((x) => x.classList.toggle('active', x === b));
    showAdminView(b.dataset.view);
  });
  // 월 선택지 채우기
  const months = [...new Set(adminRows.map((r) => admDateStr(r).slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))].sort((a, b) => b.localeCompare(a));
  const sel = document.getElementById('adm-month');
  sel.innerHTML = months.map((m) => `<option value="${m}">${admMonthLabel(m)}</option>`).join('') + `<option value="">전체 기간</option>`;
  sel.value = months[0] || '';
  // 월 선택 ↔ 날짜 범위 상호 배타
  sel.onchange = () => { const f = document.getElementById('adm-from'), t = document.getElementById('adm-to'); if (f) f.value = ''; if (t) t.value = ''; renderAdminBody(); };
  const onAdmDate = () => { sel.value = ''; renderAdminBody(); };
  document.getElementById('adm-from').onchange = onAdmDate;
  document.getElementById('adm-to').onchange = onAdmDate;
  document.getElementById('adm-date-clear').onclick = () => { const f = document.getElementById('adm-from'), t = document.getElementById('adm-to'); if (f) f.value = ''; if (t) t.value = ''; renderAdminBody(); };
  showAdminView('kpi');
}

// 관리자 페이지 사이드바 메뉴 전환
function showAdminView(view) {
  const main = document.getElementById('admin-main');
  if (!main) return;
  // 월/날짜 필터는 통계 화면에서만 의미 있으므로 그 외 화면에선 숨김
  const monthSel = document.getElementById('adm-month');
  const dateRange = document.querySelector('.topbar .date-range');
  const printBtn = document.getElementById('adm-print-btn');
  const isKpi = view === 'kpi';
  if (monthSel) monthSel.style.display = isKpi ? '' : 'none';
  if (dateRange) dateRange.style.display = isKpi ? '' : 'none';
  if (printBtn) printBtn.style.display = (view === 'login' || view === 'activity') ? 'none' : '';
  if (view === 'kpi') {
    main.innerHTML = `<div id="admin-body"></div>`;
    renderAdminBody();
  } else if (view === 'perm') {
    main.innerHTML = permissionPanelHtml();
    bindPermissionPanel();
  } else {
    main.innerHTML = `<div id="log-view"><p class="muted center" style="padding:32px">불러오는 중…</p></div>`;
    loadLogInto(document.getElementById('log-view'), view);
  }
}

// 활동/로그인 기록 라벨
const ACT_TYPE = { create: '생성', update: '수정', delete: '삭제', restore: '복원', confirm: '확정', login: '로그인' };
function fmtLogTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// 로그인/활동 기록 뷰 (관리자 페이지 사이드바) — container에 표를 채운다
async function loadLogInto(container, kind) {
  if (!container) return;
  const title = kind === 'login' ? '🔑 로그인 기록' : '📝 활동 기록';
  try {
    const rows = await api.activityLog(kind);
    if (!rows.length) { container.innerHTML = `<div class="log-panel"><h3 class="log-h">${title}</h3><p class="muted center" style="padding:28px">아직 기록이 없습니다.</p></div>`; return; }
    const head = kind === 'login'
      ? '<tr><th>시각</th><th>이름</th><th>이메일</th><th>전시장</th></tr>'
      : '<tr><th>시각</th><th>이름</th><th>동작</th><th>계약</th><th>전시장</th><th>상세</th></tr>';
    const rowHtml = rows.map((r) => {
      const t = esc(fmtLogTime(r.at));
      if (kind === 'login') return `<tr><td>${t}</td><td>${esc(r.actor_name || '-')}</td><td class="muted small">${esc(r.actor_email || '-')}</td><td>${esc(r.showroom || '-')}</td></tr>`;
      const contract = [r.contract_no, r.client_name].filter(Boolean).join(' · ') || '-';
      return `<tr><td>${t}</td><td>${esc(r.actor_name || '-')}</td><td><span class="log-type log-${esc(r.type)}">${esc(ACT_TYPE[r.type] || r.type)}</span></td><td>${esc(contract)}</td><td>${esc(r.showroom || '-')}</td><td class="muted small">${esc(r.detail || '')}</td></tr>`;
    }).join('');
    container.innerHTML = `<div class="log-panel">
      <h3 class="log-h">${title} <span class="muted small">최근 ${rows.length}건</span></h3>
      <div class="log-scroll"><table class="log-table"><thead>${head}</thead><tbody>${rowHtml}</tbody></table></div>
    </div>`;
  } catch (err) {
    container.innerHTML = `<div class="log-panel"><h3 class="log-h">${title}</h3><p class="danger center" style="padding:24px">기록을 불러오지 못했습니다: ${esc(err.message)}<br><span class="muted small">Supabase에 활동 로그 테이블(econtract_activity_log)이 필요합니다.</span></p></div>`;
  }
}

function permissionPanelHtml() {
  const opt = (v, cur, label) => `<option value="${v}" ${(cur || 'own') === v ? 'selected' : ''}>${label}</option>`;
  // 대표이사 서명 권한 칸: employees.ceo_sign 컬럼이 아직 없으면 체크 불가 + 안내
  const ceoColMissing = adminEmps.length > 0 && !adminEmps.some((e) => e.ceoSignColumn);
  const ceoAny = adminEmps.some((e) => e.ceoSign);
  // 전시장별 그룹핑 (세움os처럼)
  const byShow = {};
  for (const e of adminEmps) { const sh = admShowroom(e.showroom); (byShow[sh] = byShow[sh] || []).push(e); }
  const showNames = Object.keys(byShow).sort((a, b) => {
    const ia = SHOWROOM_ORDER.indexOf(a), ib = SHOWROOM_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'ko');
  });
  const empRow = (e) => `
    <tr>
      <td class="perm-name">${esc(e.name || '-')}</td>
      <td class="perm-cell">
        <select class="perm-sel" data-email="${esc(e.email)}">
          ${opt('own', e.scope, '본인만')}${opt('showroom', e.scope, '같은 전시장')}${opt('all', e.scope, '전체')}
        </select>
        <span class="perm-status" data-email="${esc(e.email)}"></span>
      </td>
      <td class="perm-ceo"><input type="checkbox" class="ceo-chk" data-email="${esc(e.email)}" title="대표이사 서명(수정 승인·대표이사 승인) 권한" ${e.ceoSign ? 'checked' : ''} ${ceoColMissing ? 'disabled' : ''} /></td>
    </tr>`;
  const body = showNames.length ? showNames.map((sh) => {
    const emps = byShow[sh].slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    const head = `<tr class="perm-group"><td colspan="3">${esc(sh)} <span class="muted small">${emps.length}명</span></td></tr>`;
    // 부서 정보가 있으면 부서별로 세분화 (본사처럼 인원 많은 전시장)
    const hasDept = emps.some((e) => e.department);
    if (!hasDept) return head + emps.map(empRow).join('');
    const byDept = {};
    for (const e of emps) { const d = e.department || '기타'; (byDept[d] = byDept[d] || []).push(e); }
    const deptNames = Object.keys(byDept).sort((a, b) => (a === '기타' ? 1 : b === '기타' ? -1 : a.localeCompare(b, 'ko')));
    const inner = deptNames.map((d) =>
      `<tr class="perm-subgroup"><td colspan="3">${esc(d)} <span class="muted small">${byDept[d].length}명</span></td></tr>${byDept[d].map(empRow).join('')}`
    ).join('');
    return head + inner;
  }).join('') : `<tr><td colspan="3" class="muted center" style="padding:16px">직원 명부를 불러올 수 없습니다.</td></tr>`;
  return `<aside class="perm-panel no-print">
    <h3 class="perm-title">👁 뷰어·대표이사 서명 권한 설정</h3>
    <p class="perm-hint muted small">직원별 계약서 열람 범위입니다. <b>본인만</b>(영업사원) · <b>같은 전시장</b>(지점장) · <b>전체</b>(본사 정산팀).</p>
    <p class="perm-hint muted small">✍ <b>대표이사 서명</b>에 체크한 사람만 계약완료 건 수정 승인(🔓 수정)과 목록의 대표이사 승인 서명을 할 수 있습니다.${ceoAny ? '' : ' <span class="ceo-note">아직 아무도 체크하지 않아 마스터·관리자 권한이 서명할 수 있는 상태입니다.</span>'}</p>
    ${ceoColMissing ? `<p class="perm-hint ceo-warn small">⚠ 대표이사 서명 권한을 저장할 칸이 없습니다. Supabase SQL 편집기에서 아래 한 줄을 실행해 주세요.<br><code>alter table employees add column if not exists ceo_sign boolean default false;</code></p>` : ''}
    <div class="perm-scroll"><table class="perm-table">
      <thead><tr><th>이름</th><th>열람 범위</th><th class="perm-ceo">대표이사 서명</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </aside>`;
}

function bindPermissionPanel() {
  // 대표이사 서명 권한 체크
  document.querySelectorAll('.ceo-chk').forEach((chk) => {
    chk.onchange = async () => {
      const email = chk.dataset.email, on = chk.checked;
      const status = document.querySelector(`.perm-status[data-email="${CSS.escape(email)}"]`);
      chk.disabled = true;
      if (status) { status.textContent = '저장 중…'; status.className = 'perm-status'; }
      try {
        await api.setEmployeeCeoSign(email, on);
        const emp = adminEmps.find((e) => e.email === email);
        if (emp) emp.ceoSign = on;
        if (status) { status.textContent = on ? '✔ 대표이사 서명 권한 부여' : '✔ 대표이사 서명 권한 해제'; status.className = 'perm-status ok'; }
      } catch (err) {
        chk.checked = !on;
        if (status) { status.textContent = '실패: ' + err.message; status.className = 'perm-status danger'; }
      } finally {
        chk.disabled = false;
        if (status) setTimeout(() => { status.textContent = ''; }, 2500);
      }
    };
  });
  document.querySelectorAll('.perm-sel').forEach((sel) => {
    sel.onchange = async () => {
      const email = sel.dataset.email, scope = sel.value;
      const status = document.querySelector(`.perm-status[data-email="${CSS.escape(email)}"]`);
      sel.disabled = true;
      if (status) { status.textContent = '저장 중…'; status.className = 'perm-status'; }
      try {
        await api.setEmployeeScope(email, scope);
        const emp = adminEmps.find((e) => e.email === email);
        if (emp) emp.scope = scope;
        if (status) { status.textContent = '✔ 저장됨'; status.className = 'perm-status ok'; }
      } catch (err) {
        if (status) { status.textContent = '실패: ' + err.message; status.className = 'perm-status danger'; }
      } finally {
        sel.disabled = false;
        if (status) setTimeout(() => { status.textContent = ''; }, 2500);
      }
    };
  });
}

function admDateStr(r) { return r.deposit_date || r.contract_date || ''; }
function admContracted(r) { return CONTRACTED_STAGES.has(stageOf(r)) || !!r.deposit_date; }
function admNum(v) { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; }
function admMonthLabel(m) { const [y, mo] = m.split('-'); return `${y}년 ${Number(mo)}월`; }
// 전시장 표기 정규화 (광주/광주전시장, 본사/본사 전시장 등 통합)
const SHOWROOM_ALIAS = { 'magok': '서울마곡지사', '마곡': '서울마곡지사', '마곡전시장': '서울마곡지사', '본사': '본사 전시장', '본점': '본사 전시장', '1전시장': '1전시장', '제1전시장': '1전시장', '3전시장': '3전시장', '제3전시장': '3전시장', '강화': '강화전시장', '안동': '안동전시장', '광주': '광주전시장' };
function admShowroom(v) { const s = String(v ?? '').trim(); if (!s) return '미지정'; return SHOWROOM_ALIAS[s] || s; }
const SHOWROOM_ORDER = ['서울마곡지사', '본사 전시장', '1전시장', '3전시장', '강화전시장', '안동전시장', '광주전시장'];

function renderAdminBody() {
  const wrap = document.getElementById('admin-body');
  if (!wrap) return; // 통계·KPI 화면일 때만 렌더 (다른 사이드바 화면에선 무시)
  const period = document.getElementById('adm-month')?.value || '';
  const from = document.getElementById('adm-from')?.value || '';
  const to = document.getElementById('adm-to')?.value || '';
  let rows, periodLabel;
  if (from || to) {
    rows = adminRows.filter((r) => { const d = admDateStr(r).slice(0, 10); return !!d && (!from || d >= from) && (!to || d <= to); });
    periodLabel = `${from || '처음'} ~ ${to || '오늘'}`;
  } else if (period) {
    rows = adminRows.filter((r) => admDateStr(r).slice(0, 7) === period);
    periodLabel = admMonthLabel(period);
  } else {
    rows = adminRows; periodLabel = '전체 기간';
  }
  // ── KPI 집계 ──
  const contracted = rows.filter(admContracted);
  const canceled = rows.filter((r) => stageOf(r) === 'canceled');
  const quotes = rows.filter((r) => !admContracted(r) && stageOf(r) !== 'canceled');
  const conv = (contracted.length + quotes.length) ? Math.round(contracted.length / (contracted.length + quotes.length) * 100) : 0;
  const sumAmt = contracted.reduce((a, r) => a + admNum(r.total_amount), 0);
  const sumDep = contracted.reduce((a, r) => a + admNum(r.deposit_amount || r.down_payment), 0);
  const kpi = [
    { label: `계약완료 (${periodLabel})`, val: `${contracted.length}건`, cls: 'ok' },
    { label: '견적·진행중', val: `${quotes.length}건` },
    { label: '계약 전환율', val: `${conv}%`, cls: 'brand' },
    { label: '총 계약금액', val: `${fmtMan(sumAmt)}만`, cls: 'brand' },
    { label: '받은 계약금 합계', val: `${fmtMan(sumDep)}만`, cls: 'ok' },
    { label: '취소', val: `${canceled.length}건`, cls: 'danger' },
  ];
  // ── 전시장 → 영업사원 → 월별 계약(완료) 건수 ──
  const months = [...new Set(contracted.map((r) => admDateStr(r).slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))].sort();
  // 그룹: 전시장 → 영업사원 (개인). 2명 이상 함께 적힌 건은 별도 '공동 계약'으로 분리
  // 전시장 소속은 세움os 직원 명부(employees) 기준 — 계약서에 적힌 전시장이 달라도 소속대로 묶임
  const empShow = {}; // 이름 -> 공식 전시장(한글)
  for (const e of adminEmps) if (e.name) empShow[e.name.trim()] = admShowroom(e.showroom);
  const groups = {}; // showroom -> salesperson -> { done, quotes, amt, dep }
  const coop = {};   // "names" -> { sh, sp, done, quotes, amt, dep }
  const isCoop = (sp) => sp.split(/[,\/]/).map((s) => s.trim()).filter(Boolean).length >= 2;
  const ensure = (sh, sp) => { groups[sh] = groups[sh] || {}; return groups[sh][sp] = groups[sh][sp] || { done: 0, quotes: 0, amt: 0, dep: 0 }; };
  for (const r of rows) {
    const sp = (r.salesperson || '미지정').trim();
    // 소속 전시장: 직원 명부 우선, 없으면 계약서에 적힌 전시장
    const sh = empShow[sp] || admShowroom(r.showroom);
    let g;
    if (isCoop(sp)) { g = coop[sh + '|' + sp] = coop[sh + '|' + sp] || { sh, sp, done: 0, quotes: 0, amt: 0, dep: 0 }; }
    else { g = ensure(sh, sp); }
    if (admContracted(r)) { g.done += 1; g.amt += admNum(r.total_amount); g.dep += admNum(r.deposit_amount || r.down_payment); }
    else if (stageOf(r) !== 'canceled') { g.quotes += 1; }
  }
  const showNames = Object.keys(groups).sort((a, b) => {
    const ia = SHOWROOM_ORDER.indexOf(a), ib = SHOWROOM_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'ko');
  });

  // ── 전시장 → 영업사원(개인) 실적 표 (선택 기간) ──
  let table;
  if (!rows.length) {
    table = `<p class="muted center" style="padding:28px">${periodLabel}에 해당하는 계약이 없습니다.</p>`;
  } else if (!showNames.length) {
    table = `<p class="muted center" style="padding:28px">개인 영업사원 실적이 없습니다. (아래 공동 계약 참고)</p>`;
  } else {
    let gDone = 0, gQuote = 0, gAmt = 0, gDep = 0, body = '';
    for (const sh of showNames) {
      const sps = Object.keys(groups[sh]).sort((a, b) => groups[sh][b].done - groups[sh][a].done || a.localeCompare(b, 'ko'));
      let sDone = 0, sQuote = 0, sAmt = 0, sDep = 0, spRows = '';
      for (const sp of sps) {
        const g = groups[sh][sp];
        const denom = g.done + g.quotes;
        const conv = denom ? Math.round(g.done / denom * 100) : 0;
        sDone += g.done; sQuote += g.quotes; sAmt += g.amt; sDep += g.dep;
        spRows += `<tr>
          <td class="adm-sp">${esc(sp)}</td>
          <td class="right adm-tot">${g.done || '·'}</td>
          <td class="right muted">${g.quotes || '·'}</td>
          <td class="right">${denom ? conv + '%' : '·'}</td>
          <td class="right">${fmtMan(g.amt) || '·'}</td>
          <td class="right">${fmtMan(g.dep) || '·'}</td></tr>`;
      }
      gDone += sDone; gQuote += sQuote; gAmt += sAmt; gDep += sDep;
      body += `<tr class="adm-show"><td>${esc(sh)} <span class="muted small">${sps.length}명</span></td>
        <td class="right adm-tot">${sDone || '·'}</td><td class="right">${sQuote || '·'}</td>
        <td class="right">·</td><td class="right">${fmtMan(sAmt) || '·'}</td><td class="right">${fmtMan(sDep) || '·'}</td></tr>${spRows}`;
    }
    table = `<div class="adm-scroll"><table class="adm-table">
      <thead><tr><th>전시장 / 영업사원</th><th class="right">계약완료</th><th class="right">견적·진행</th><th class="right">전환율</th><th class="right">계약금액(만)</th><th class="right">받은계약금(만)</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td>개인 합계</td><td class="right adm-tot">${gDone}</td><td class="right">${gQuote}</td><td class="right">·</td><td class="right">${fmtMan(gAmt) || '·'}</td><td class="right">${fmtMan(gDep) || '·'}</td></tr></tfoot>
    </table></div>`;
  }

  // ── 공동 계약(2인 이상) 별도 표 ──
  const coopList = Object.values(coop).sort((a, b) => b.done - a.done || b.amt - a.amt || a.sp.localeCompare(b.sp, 'ko'));
  let coopTable = '';
  if (coopList.length) {
    let cD = 0, cQ = 0, cA = 0, cP = 0;
    const rowsHtml = coopList.map((g) => {
      const denom = g.done + g.quotes; const conv = denom ? Math.round(g.done / denom * 100) : 0;
      cD += g.done; cQ += g.quotes; cA += g.amt; cP += g.dep;
      return `<tr>
        <td class="adm-sp">${esc(g.sp)}</td><td class="muted">${esc(g.sh)}</td>
        <td class="right adm-tot">${g.done || '·'}</td><td class="right muted">${g.quotes || '·'}</td>
        <td class="right">${denom ? conv + '%' : '·'}</td>
        <td class="right">${fmtMan(g.amt) || '·'}</td><td class="right">${fmtMan(g.dep) || '·'}</td></tr>`;
    }).join('');
    coopTable = `
      <h3 class="adm-h">공동 계약 <span class="muted small">— 2인 이상 함께 진행한 건 (개인 실적과 분리)</span></h3>
      <div class="adm-scroll"><table class="adm-table">
        <thead><tr><th>공동 영업사원</th><th>전시장</th><th class="right">계약완료</th><th class="right">견적·진행</th><th class="right">전환율</th><th class="right">계약금액(만)</th><th class="right">받은계약금(만)</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot><tr><td colspan="2">공동 합계</td><td class="right adm-tot">${cD}</td><td class="right">${cQ}</td><td class="right">·</td><td class="right">${fmtMan(cA) || '·'}</td><td class="right">${fmtMan(cP) || '·'}</td></tr></tfoot>
      </table></div>`;
  }

  // ── 목표 대비 달성률 표 (개인 영업사원, 월 목표 기준) ──
  const individuals = [];
  for (const sh of showNames) for (const sp of Object.keys(groups[sh])) individuals.push({ sh, sp, ...groups[sh][sp] });
  individuals.sort((a, b) => b.done - a.done || b.amt - a.amt || a.sp.localeCompare(b.sp, 'ko'));
  const targetTable = individuals.length ? `<div class="adm-scroll"><table class="adm-table adm-target-table">
    <thead><tr><th>영업사원</th><th>전시장</th><th class="right">계약완료</th><th class="right">목표(건)</th><th class="right">달성률</th><th class="right">계약금액(만)</th><th class="right">목표(만)</th><th class="right">달성률</th></tr></thead>
    <tbody>${individuals.map((s) => {
      const t = adminTargets[s.sp] || {};
      return `<tr data-sp="${esc(s.sp)}" data-done="${s.done}" data-amt="${s.amt}">
        <td class="adm-sp">${esc(s.sp)}</td><td class="muted">${esc(s.sh)}</td>
        <td class="right adm-tot">${s.done}</td>
        <td class="right"><input class="adm-target" data-kind="count" value="${t.count || ''}" inputmode="numeric" placeholder="—" /></td>
        <td class="right adm-ach" data-kind="count">${achHtml(s.done, t.count)}</td>
        <td class="right">${fmtMan(s.amt) || '·'}</td>
        <td class="right"><input class="adm-target adm-target-amt" data-kind="amount" value="${t.amount || ''}" inputmode="numeric" placeholder="—" /></td>
        <td class="right adm-ach" data-kind="amount">${achHtml(s.amt, t.amount)}</td></tr>`;
    }).join('')}</tbody>
  </table></div>` : '';

  wrap.innerHTML = `
    <div class="adm-report-head">㈜세움디자인하우징 · 계약 통계 · KPI <b>${periodLabel}</b></div>
    <div class="kpi-row">${kpi.map((k) => `<div class="kpi-card"><div class="kpi-val ${k.cls || ''}">${k.val}</div><div class="kpi-label">${k.label}</div></div>`).join('')}</div>
    <h3 class="adm-h">전시장 · 영업사원별 실적 <span class="muted small">— ${periodLabel} · 개인 (계약완료 기준)</span></h3>
    ${table}
    ${coopTable}
    ${individuals.length ? `<h3 class="adm-h">🎯 목표 대비 달성률 <span class="muted small">— ${periodLabel} 월 목표 (목표값은 이 기기에 저장)</span></h3>${targetTable}` : ''}`;

  // 목표 입력 → 저장 + 달성률 즉시 갱신
  wrap.querySelectorAll('.adm-target').forEach((inp) => {
    inp.oninput = () => {
      inp.value = inp.value.replace(/[^\d]/g, '');
      const tr = inp.closest('tr');
      const sp = tr.dataset.sp, kind = inp.dataset.kind;
      const t = adminTargets[sp] = adminTargets[sp] || {};
      t[kind] = inp.value ? Number(inp.value) : 0;
      saveTargets();
      const actual = kind === 'count' ? Number(tr.dataset.done) : Number(tr.dataset.amt);
      const cell = tr.querySelector(`.adm-ach[data-kind="${kind}"]`);
      if (cell) cell.innerHTML = achHtml(actual, t[kind]);
    };
  });
}

// ---------- 휴지통 화면 ----------
async function renderTrash() {
  current = null; currentId = null; dirty = false;
  app.innerHTML = `
    <div class="topbar no-print">
      <div class="brand"><span class="logo">SEUM</span> 휴지통 <small>삭제된 계약</small></div>
      <div class="actions">
        <button class="btn" id="back-btn">← 목록으로</button>
      </div>
    </div>
    <div class="list-wrap no-print">
      <p class="muted trash-note"><b>복원</b>하면 계약 목록으로 되돌아갑니다.${canManageList() ? ' <b>영구삭제</b>하면 다시 살릴 수 없습니다.' : ' (영구삭제는 관리자만 가능합니다.)'}</p>
      <table class="list-table">
        <thead>
          <tr>
            <th>계약번호</th><th>영업사원</th><th>건축주</th><th>현장주소</th>
            <th class="right">제품합계(만원)</th><th>계약일자</th><th>삭제일시</th><th></th>
          </tr>
        </thead>
        <tbody id="trash-body"><tr><td colspan="8" class="muted center">불러오는 중...</td></tr></tbody>
      </table>
    </div>`;
  document.getElementById('back-btn').onclick = () => go('#/');
  loadTrash();
}

async function loadTrash() {
  const body = document.getElementById('trash-body');
  try {
    const rows = await api.list('', { deleted: true });
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="8" class="muted center">휴지통이 비어 있습니다.</td></tr>`;
      return;
    }
    body.innerHTML = rows.map((r) => `
      <tr data-id="${r.id}">
        <td>${esc(r.contract_no || '-')}</td>
        <td>${esc(r.salesperson || '-')}</td>
        <td>${esc(r.client_name || '-')}</td>
        <td class="ellipsis">${esc(r.site_address || '-')}</td>
        <td class="right">${fmtMan(r.total_amount) || '-'}</td>
        <td>${esc(r.contract_date || '-')}</td>
        <td class="muted small">${esc(r.deleted_at ? fmtSignDate(r.deleted_at) : '-')}</td>
        <td class="trash-actions">
          <button class="btn tiny primary" data-restore="${r.id}">복원</button>
          ${canManageList() ? `<button class="btn tiny danger" data-purge="${r.id}">영구삭제</button>` : ''}
        </td>
      </tr>`).join('');
    bindTrashActions();
  } catch (err) {
    body.innerHTML = `<tr><td colspan="8" class="center danger">휴지통을 불러오지 못했습니다: ${esc(err.message)}</td></tr>`;
  }
}

function bindTrashActions() {
  const body = document.getElementById('trash-body');
  body.querySelectorAll('[data-restore]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try {
        const rec = await api.get(b.dataset.restore); // 복원: 삭제표시만 제거
        const data = rec.data || {};
        delete data.deletedAt;
        await api.update(b.dataset.restore, data);
        loadTrash();
      } catch (err) {
        alert('복원 실패: ' + err.message);
        b.disabled = false;
      }
    };
  });
  body.querySelectorAll('[data-purge]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('영구 삭제하면 되돌릴 수 없습니다.\n정말 삭제할까요?')) return;
      b.disabled = true;
      try {
        await api.remove(b.dataset.purge); // 영구삭제: DB에서 완전 제거
        loadTrash();
      } catch (err) {
        alert('영구삭제 실패: ' + err.message);
        b.disabled = false;
      }
    };
  });
}

// ---------- 새 계약: 모델 선택 화면 ----------
function renderModelPicker() {
  current = null; currentId = null; dirty = false;
  // 전시장별로 그 전시장 소속 모델만 표시 (모델을 고르면 전시장이 함께 자동 설정됨)
  const modelCard = (m) => `
    <button class="mp-card mp-model" data-model="${m.id}">
      <img class="mp-photo" src="/img/models/${m.photoId || m.id}.jpg" alt="${esc(m.name)} 대표사진" loading="lazy" onerror="this.remove()" />
      <span class="mp-body">
        <span class="mp-name">${esc(m.name)}</span>
        <span class="mp-meta">${esc(m.category)} · ${m.area}평</span>
        <span class="mp-price">시작가 ${fmtMan(m.startPrice)}만</span>
      </span>
    </button>`;
  const showroomSections = SHOWROOMS.map((sr) => {
    const models = MODELS.filter((m) => m.showroom === sr);
    if (!models.length) return '';
    return `<h3 class="mp-cat mp-showroom">🏢 ${esc(sr)} <span class="muted small">${models.length}개 모델</span></h3>
      <div class="mp-grid">${models.map(modelCard).join('')}</div>`;
  }).join('');
  app.innerHTML = `
    <div class="topbar no-print">
      <div class="brand"><a href="#/" class="back">← 목록</a></div>
      <div class="doc-meta"><span class="muted">새 계약서</span></div>
      <div class="actions"></div>
    </div>
    <div class="model-picker no-print">
      <h2 class="mp-title">어떤 계약서로 만들까요?</h2>
      <div class="mp-grid mp-basic-grid">
        <button class="mp-card mp-basic" data-model="blank">
          <span class="mp-name">📄 기본 계약서</span>
          <span class="mp-meta">통합(전체 옵션) 빈 양식 · 모델 없이 모든 옵션 표시</span>
        </button>
      </div>
      <h3 class="mp-section-title">전시장별 모델 계약서</h3>
      <p class="muted small">모델을 고르면 해당 전시장·시작가·기본 평수가 자동으로 세팅된 계약서가 열립니다.</p>
      ${showroomSections}
    </div>`;
  app.querySelectorAll('.mp-card').forEach((b) => {
    b.onclick = () => go(`#/new/${b.dataset.model}`); // 모델이 전시장을 알고 있어 자동 설정됨
  });
}

// ---------- 편집 화면 ----------
async function openEditor(id, modelId = null, { dup = false } = {}) {
  currentId = id;
  dupView = false;
  touchedItems = new Set();
  if (id === SAMPLE_ID) {
    // 샘플은 DB에 없는 참고용 양식 → 새 계약서처럼 다룬다(저장 시 새로 생성)
    current = sampleContract();
    current.contractNo = '';
    currentId = null;
  } else if (id) {
    try {
      const rec = await api.get(id, { dup });
      current = rec.data;
      current.contractNo = rec.contract_no;
      dupView = !!dup; // 중복 열람은 읽기전용
    } catch (err) {
      alert('계약서를 불러오지 못했습니다: ' + err.message);
      return go('#/');
    }
  } else {
    current = modelId === CUSTOM_MODEL.id ? customContract() : modelId ? modelContract(modelId) : emptyContract();
    // 새 계약: 전시장은 항상 로그인 영업사원의 소속으로(모델 소속과 무관). 영업사원은 로그인 이름.
    if (me?.showroom) current.showroom = me.showroom;
    if (me?.name && !current.salesperson) current.salesperson = me.name;
  }
  normalizeContract(current);
  // 기존에 저장된 계약(currentId 있음)은 단가표가 바뀌어도 저장 금액을 보존(소급 적용 금지)
  recalc(current, { reprice: !currentId, touched: touchedItems });
  // 관리자면 직원 명부를 확보해 전시장을 영업사원 소속으로 정렬(목록을 안 거치고 바로 연 경우 대비)
  if (canManageList() && !employeeList.length) {
    try { employeeList = await api.employees(); } catch { /* 명부 실패 시 서버 저장 시 강제됨 */ }
  }
  syncShowroomFromSalesperson(); // 전시장을 영업사원 소속 기준으로 표시 정렬(명부 있으면)
  renderEditor();
}

// 영업사원의 소속 전시장을 직원 명부에서 찾아 current.showroom에 반영(있을 때만).
// 명부(employeeList)는 관리자만 로드됨 → 일반 직원은 로그인 소속(me.showroom) 유지.
function syncShowroomFromSalesperson() {
  const sp = String(current?.salesperson || '').trim();
  if (!sp || !employeeList.length) return;
  const emp = employeeList.find((e) => String(e.name || '').trim() === sp);
  if (emp && emp.showroom) current.showroom = emp.showroom;
}

// 대표이사 서명 수정 허용 창: 서명 시각부터 24시간
const UNLOCK_WINDOW_MS = 24 * 60 * 60 * 1000;
function unlockActive(c) {
  const at = c && c.editUnlock && c.editUnlock.at ? new Date(c.editUnlock.at).getTime() : 0;
  return at > 0 && (Date.now() - at) < UNLOCK_WINDOW_MS;
}
function unlockEndLabel(c) {
  const at = c && c.editUnlock && c.editUnlock.at ? new Date(c.editUnlock.at).getTime() : 0;
  if (!at) return '';
  const end = new Date(at + UNLOCK_WINDOW_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(end.getMonth() + 1)}/${p(end.getDate())} ${p(end.getHours())}:${p(end.getMinutes())}`;
}

function renderEditor() {
  const c = current;
  // 잠금: 계약완료(및 이후) 단계이거나, 한 번이라도 계약완료를 거친 건(lockedOnce)이면 봉인.
  // 대표이사 서명으로 해제하면 24시간 동안(누구나) 수정 가능. 그 시간이 지나면 다시 잠김.
  const sealed = CONTRACTED_STAGES.has(stageOf(c)) || !!c.lockedOnce;
  const unlocked = unlockActive(c);
  editorLocked = dupView || (sealed && !unlocked);
  const [y, mo, d] = (c.contractDate || '').split('-');

  app.innerHTML = `
    <div class="topbar no-print">
      <div class="brand"><a href="#/" class="back">← 목록</a></div>
      <div class="doc-meta">
        ${c.contractNo ? `계약번호 <b>${esc(c.contractNo)}</b>` : '<span class="muted">새 계약서 (저장 시 번호 부여)</span>'}
        ${c.modelName ? `<span class="model-badge">${esc(c.modelName)}</span>` : ''}
        ${dupView ? '<span class="viewonly-badge">👁 다른 전시장 계약 · 읽기전용</span>' : ''}
        <span id="dirty-flag" class="muted"></span>
      </div>
      <div class="actions">
        ${dupView ? ''
          : (sealed && unlocked)
            ? `<span class="unlock-badge" title="대표이사 승인으로 수정 가능 상태입니다 (누구나 수정 가능). ${esc(unlockEndLabel(c))}까지">🔓 수정 가능 · ${esc(unlockEndLabel(c))}까지</span>`
            : editorLocked
              ? '<button type="button" class="btn warn" id="edit-unlock-btn" title="계약완료 확정 건 — 대표이사 전자서명 후 24시간 동안 수정 가능">🔓 수정(대표이사 서명)</button>'
              : ''}
        <button class="btn" id="print-btn">🖨 인쇄</button>
        <button class="btn" id="pdf-btn" title="PDF 파일로 저장 (저장 대화상자에서 'PDF로 저장' 선택)">📄 PDF 저장</button>
        ${dupView ? '' : '<button class="btn primary" id="save-btn">💾 저장</button>'}
        ${accountChip()}
      </div>
    </div>

    <div class="manage-bar no-print">
      <span class="mb-title">관리</span>
      <label>진행상태
        <select id="stage-select" class="mb-stage stage-${stageOf(c)}">
          ${STAGES.filter((s) => !s.hidden || s.key === stageOf(c)).map((s) => `<option value="${s.key}" ${stageOf(c) === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
        </select>
      </label>
      <span id="deposit-info" class="dep-info no-print"></span>
      <label>전시장 <span class="req">*</span> ${showroomSelect(c.showroom)}</label>
      <label>영업사원 <span class="req">*</span> ${field('salesperson', c.salesperson, 'manage')}</label>
      <label>제품 모델명 <span class="req">*</span> ${modelSelect(c.modelId)}</label>
      <label>인허가 구분 <span class="req">*</span>
        <select id="permit-select" class="mb-stage permit-${esc(c.permitType || 'none')}">
          <option value="" ${!c.permitType ? 'selected' : ''}>- 선택</option>
          <option value="temporary" ${c.permitType === 'temporary' ? 'selected' : ''}>컨테이너·체류형쉼터 (가설건축물축조신고)</option>
          <option value="permit" ${c.permitType === 'permit' ? 'selected' : ''}>주택 (준공용 인허가)</option>
        </select>
      </label>
      <span class="mb-hint muted small">※ 목록 분류·검색용 (계약서 인쇄에는 표시 안 됨) · <b>전시장·영업사원·현장주소·제품 모델명·인허가 구분은 필수</b></span>
    </div>

    ${editorLocked ? `
    <div class="locked-notice no-print">
      <div class="ln-title">🔒 계약금을 수령한 계약완료 계약서입니다.</div>
      <div class="ln-body">${canCeoSign()
        ? `원본 계약서는 되도록 수정하지 마시고, 추가금·변경사항은 아래 <b>‘추가 사항·변경 이력’</b>에 기록해 주세요. 꼭 수정해야 한다면 상단 <b>‘🔓 수정(대표이사 서명)’</b>으로 진행하세요.`
        : `<b>대표이사만 수정할 수 있습니다. 대표님과 상의 후 진행 바랍니다.</b><br>추가금·변경사항은 아래 <b>‘추가 사항·변경 이력’</b>에 기록해 주세요. (신분증·협의도면 첨부는 계속 가능합니다)`}</div>
    </div>` : ''}

    <div class="idcard-bar no-print">
      <div class="ic-head">
        <span class="mb-title">신분증 · 사업자등록증 첨부</span>
        <span class="ic-hint muted small">개인 고객은 신분증, 사업자 고객은 사업자등록증 첨부 (이미지·PDF · 내부 자료 · 계약서 인쇄에는 표시 안 됨)</span>
        <span class="grow"></span>
        <label class="btn tiny primary ic-add-btn">＋ 첨부 추가
          <input type="file" id="idcard-input" accept="image/*,application/pdf,.pdf" multiple hidden />
        </label>
      </div>
      <div id="idcard-grid" class="ic-grid"></div>
    </div>

    <div class="idcard-bar no-print">
      <div class="ic-head">
        <span class="mb-title">협의도면 첨부</span>
        <span class="ic-hint muted small">협의 도면(평면도 등) 이미지·PDF 보관용 (내부 자료 · 계약서 인쇄에는 표시 안 됨)</span>
        <span class="grow"></span>
        <button type="button" id="dw-3d-btn" class="btn tiny dw-3d-btn" title="3D 홈플래너에서 도면을 만들고 '계약서로 보내기'를 누르면 이 협의도면에 바로 첨부됩니다 (새 창)">🏠 3D도면 만들기</button>
        <button type="button" id="dw-mat-btn" class="btn tiny dw-mat-btn" title="자재 선택 페이지에서 항목별 자재를 고르고 '계약서로 보내기'를 누르면 선택표가 협의도면에 첨부됩니다 (새 창)">🎨 자재 선택</button>
        <label class="btn tiny primary dw-add-btn">＋ 도면 추가
          <input type="file" id="drawing-input" accept="image/*,application/pdf,.pdf" multiple hidden />
        </label>
      </div>
      <div id="drawing-grid" class="ic-grid"></div>
    </div>

    <div id="contract" class="contract${isCustom(c) ? ' tpl-custom' : ''}">
      <header class="c-head">
        <div class="c-logo"><img class="c-logo-img" src="${SUPPLIER.logoImage}" alt="세움 로고" onerror="this.style.display='none';this.nextElementSibling.style.display='inline-block';" /><span class="logo" style="display:none">SEUM</span><div>㈜세움디자인하우징</div></div>
        <h1>계 약 서${isCustom(c) ? '<span class="c-sub">〈 고객 맞춤형 주택 〉</span><span class="c-sub2">(13~19평 기본 평당 290만원 · 20평 이상 평당 280만원)</span>' : ''}</h1>
        <div class="c-bank">[ (주)세움디자인하우징 : ${esc(SUPPLIER.bankAccount)} ]</div>
      </header>
      ${isCustom(c) ? `<div class="c-tagline">※ 모듈러주택, 새로운 가격 혁신 변화 — 고객 취향대로 선택하는 맞춤형 주택 <span class="c-tagline-sub">(㈜세움디자인하우징 모델하우스 기준으로 시공)</span></div>` : ''}
      ${isCustom(c) ? `<table class="grid base-spec-grid"><tr><th class="sec">[ 기 본 주 택 포 함 사 항 ]</th></tr><tr><td class="base-spec">${esc(c.baseSpec || customBaseSpec())}</td></tr></table>` : ''}

      <table class="grid main-grid">
        <colgroup><col style="width:6%"><col style="width:13%"><col style="width:18%"><col style="width:30%"><col style="width:8%"><col style="width:25%"></colgroup>
        <tr class="section-row">
          <th colspan="3" class="sec">계 약 금 액</th>
          <th colspan="3" class="sec">주 문 내 용</th>
        </tr>
        ${renderRows()}
      </table>
      ${renderOptionGrid()}

      <table class="grid extra-cost-grid ${hasExtraCosts(c) ? '' : 'ec-empty'}">
        <colgroup><col style="width:52%"><col style="width:33%"><col style="width:15%"></colgroup>
        <tr><th class="sec ec-head" colspan="3">
          [ 기타 비용 ]
          <span class="muted small no-print">어닝 등 추가 옵션을 입력하세요</span>
          ${editorLocked ? '' : '<button type="button" class="btn tiny no-print" id="ec-add">+ 항목 추가</button>'}
        </th></tr>
        ${renderExtraCosts()}
      </table>

      <table class="grid extra-grid">
        <tr><th class="sec extra-head">[ 서비스 · 기타 내용 ]</th></tr>
        <tr>
          <td class="extra-cell">
            <textarea class="f extra ${editorLocked ? 'locked' : ''} ${fieldDiff('extraNotes', c.extraNotes || '').changed ? 'diff-new' : ''}" data-path="extraNotes" rows="2" placeholder="추가 계약 내용을 입력하세요. (특약·서비스 등)" ${editorLocked ? 'readonly' : ''}>${esc(c.extraNotes || '')}</textarea>
          </td>
        </tr>
      </table>

      <table class="grid terms-grid">
        <tr><th class="sec terms-head" colspan="2">[ 약 관 ]</th></tr>
        <tr>
          <td class="terms-cell">
            <ul class="terms-list" id="terms-list">${renderTerms()}</ul>
          </td>
        </tr>
      </table>

      <table class="grid sign-grid">
        <colgroup><col style="width:10%"><col style="width:40%"><col style="width:12%"><col style="width:38%"></colgroup>
        <tr>
          <td rowspan="3" class="sign-label">공급자</td>
          <td class="sign-co">${esc(SUPPLIER.company)}</td>
          <td rowspan="3" class="sign-label">계약자<br><span class="muted small">(건축주)</span></td>
          <td class="sign-field"><span class="fl">건축주 <span class="req no-print">*</span></span> <span class="sign-name">${field('client.name', c.client.name, 'name')}</span> ${signSlot('client')}</td>
        </tr>
        <tr>
          <td class="sign-co">사업자번호 : ${esc(SUPPLIER.bizNo)}</td>
          <td class="sign-field"><span class="fl">생년월일 <span class="req no-print">*</span></span> ${field('client.birth', c.client.birth)}</td>
        </tr>
        <tr>
          <td class="sign-co sign-co-rep">대표 ${esc(SUPPLIER.ceo)} ${signSlot('supplier')}</td>
          <td class="sign-field"><span class="fl">연락처 <span class="req no-print">*</span></span> ${field('client.phone', c.client.phone)}</td>
        </tr>
        <tr>
          <td class="sign-label">　</td>
          <td class="sign-co muted small">상기 계약내용에 대하여 공급자와 계약자는 상호 합의하여 계약을 체결함.</td>
          <td class="sign-label">주소</td>
          <td class="sign-field">${wrapField('client.address', c.client.address, 'addr')}</td>
        </tr>
      </table>
    </div>
    ${currentId ? `
    <div class="history-sec no-print">
      <div class="history-head">📌 추가 사항 · 변경 이력 <span class="muted small">(원본 계약서와 별개 · 인쇄 안 됨)</span></div>
      <p class="history-guide muted small">원본 계약서는 되도록 수정하지 마시고, 추가금·설계/시공 변경 등은 아래에 기록해 주세요.</p>
      <div id="history-list" class="history-list"></div>
      <div class="history-add">
        <div class="hist-row">
          <select id="history-kind" class="hist-kind" title="구분">
            <optgroup label="입금">
              ${['계약금 추가금', '중도금 1차', '중도금 2차', '중도금 3차', '잔금 1차', '잔금 2차', '기타 추가금'].map((k) => `<option value="${k}">${k}</option>`).join('')}
            </optgroup>
            <optgroup label="변경·기타">
              ${['계약변경', '설계변경', '시공변경', '특이사항', '기타'].map((k) => `<option value="${k}">${k}</option>`).join('')}
            </optgroup>
          </select>
          <div class="history-amount-wrap" id="history-pay-fields">
            <input id="history-amount" class="history-amount" type="text" inputmode="numeric" placeholder="금액" />
            <span class="history-amount-unit">만원</span>
          </div>
          <div class="history-methods" id="history-method-fields">
            ${['계좌이체', '카드', '현금'].map((m) => `<label class="history-method"><input type="checkbox" name="history-method" value="${m}"/> ${m}</label>`).join('')}
          </div>
        </div>
        <div class="hist-row">
          <input id="history-recv-date" class="hist-recv" type="date" title="날짜" value="${esc(todayYmd())}" />
          <input id="history-recv-team" class="hist-recv" type="text" placeholder="소속 팀/전시장" value="${esc(me?.showroom || '')}" />
          <input id="history-recv-by" class="hist-recv" type="text" placeholder="작성자" value="${esc(me?.name || '')}" />
        </div>
        <div class="hist-row">
          <textarea id="history-input" class="history-input" rows="2" placeholder="메모 (추가금 사유 · 계약 변경 내용 등)"></textarea>
          <button type="button" class="btn tiny primary" id="history-add-btn">＋ 이력 추가</button>
        </div>
      </div>
    </div>` : ''}`;

  bindEditor();
  updateTotals();
}

// 좌측 계약금액 / 우측 주문내용을 한 행씩 짝지어 렌더
function renderRows() {
  const c = current;
  // 좌측(계약금액) 행 정의
  const left = [
    { label: '제품공급가', type: 'supply', key: 'productSupply' },
    { label: '부가세(Vat)', type: 'calc', key: 'vat' },
    { label: '제품 합계', type: 'calc', key: 'productTotal', strong: true },
    // 결제 조건(payPlan)별 입금 시점·비율 — 새 계약은 '시작 전 입금 · 중도금3 17% · 잔금 3%'
    ...['downPayment', 'interim1', 'interim2', 'interim3', 'balance'].map((key) => ({
      label: { downPayment: '계약금', interim1: '중도금 1', interim2: '중도금 2', interim3: '중도금 3', balance: '잔금' }[key],
      type: 'pay', key, desc: payPlanOf(c).desc[key],
      pct: key === 'balance' ? payPlanOf(c).balance : Math.round(payPlanOf(c)[key === 'downPayment' ? 'down' : key] * 100),
    })),
    { label: '계약일자', type: 'date' },
    { label: '현장주소', type: 'site' },
  ];

  const rows = [];
  // 추가 선택 옵션(opt) 항목은 아래 별도 표에 렌더 — 본표에는 기본 항목만(원래 인덱스 유지)
  const main = c.items.map((item, idx) => ({ item, idx })).filter((x) => !x.item.opt);
  const maxLen = Math.max(left.length, main.length);
  for (let i = 0; i < maxLen; i++) {
    const m = main[i];
    rows.push(`<tr>${leftCell(left[i])}${rightCell(m && m.item, m ? m.idx : i)}</tr>`);
  }
  return rows.join('');
}

// 고객 맞춤형: 추가 선택 옵션 표 (묶음별). 인쇄·PDF에는 선택 여부와 관계없이 전체 옵션을 표시
function renderOptionGrid() {
  const c = current;
  if (!c.items.some((it) => it.opt)) return '';
  let gno = 0; // 묶음 번호: 이 계약서에 있는 묶음 순서대로 자동 부여
  const body = CUSTOM_GROUPS.map((g) => {
    const rows = c.items.map((item, idx) => ({ item, idx })).filter((x) => x.item.opt === g.key);
    if (!rows.length) return '';
    gno += 1;
    return `<tbody class="opt-body" data-opt-group="${g.key}">
        <tr class="opt-group"><th colspan="3">${gno}. ${esc(g.label)}${g.desc ? ` <span class="opt-desc">${esc(g.desc)}</span>` : ''}</th></tr>
        ${rows.map(({ item, idx }) => `<tr class="opt-row" data-opt-row="${idx}">${rightCell(item, idx)}</tr>`).join('')}
      </tbody>`;
  }).join('');
  return `
      <table class="grid main-grid opt-grid" id="opt-grid">
        <colgroup><col style="width:52%"><col style="width:15%"><col style="width:33%"></colgroup>
        <thead><tr><th class="sec" colspan="3">추 가 선 택 옵 션
          <span class="muted small no-print opt-hint">수량(평·m·개)을 입력한 옵션만 금액에 반영됩니다 · 인쇄·PDF에는 전체 옵션이 표시됩니다</span></th></tr></thead>
        ${body}
      </table>`;
}

// 결제 항목 표시용 퍼센트 (수기 수정값 우선, 없으면 기본 비율)
function payPct(c, row) {
  const p = c.amounts && c.amounts.payPct;
  const v = p && p[row.key];
  return (v === 0 || v) ? v : row.pct;
}

function leftCell(row) {
  if (!row) return `<td class="lbl empty"></td><td colspan="2" class="empty"></td>`;
  const c = current;
  if (row.type === 'calc') {
    return `<td class="lbl">${row.label}</td>
      <td colspan="2" class="amt ${row.strong ? 'strong' : ''}">
        <span class="auto" data-total="${row.key}">${fmtMan(c.amounts[row.key])}</span> <span class="unit">만원</span>
      </td>`;
  }
  if (row.type === 'supply') {
    // 주문내용 금액 합계가 자동으로 채워짐. 직접 입력하면 그 값이 우선됨.
    const ro = editorLocked ? 'readonly' : '';
    const lc = editorLocked ? 'locked' : '';
    const manualEmpty = c.amounts.supplyManual === '' || c.amounts.supplyManual == null;
    const shown = manualEmpty ? fmtMan(c.amounts.itemsSupply) : c.amounts.supplyManual;
    return `<td class="lbl">${row.label}</td>
      <td colspan="2" class="amt">
        <input class="f amt right ${lc}" data-path="amounts.supplyManual" value="${esc(shown)}" title="주문내용 금액의 합계가 자동 입력됩니다. 직접 입력하면 그 값이 우선됩니다(지우면 다시 합계)." ${ro} />
        <span class="unit">만원</span>
        <span class="pay-diff no-print" id="pay-diff"></span>
      </td>`;
  }
  if (row.type === 'pay') {
    // 비율대로 자동 배분되며, 직접 입력하면 그 값이 우선됨(수동 조정)
    const ro = editorLocked ? 'readonly' : '';
    const lc = editorLocked ? 'locked' : '';
    return `<td class="lbl">${row.label}</td>
      <td class="amt">
        <input class="f amt right ${lc}" data-path="amounts.${row.key}" data-pay="${row.key}" value="${esc(fmtMan(c.amounts[row.key]))}" title="비율대로 자동 입력됩니다. 직접 입력하면 그 값이 우선됩니다(수동 조정)." ${ro} />
        <span class="unit">만원</span>
      </td>
      <td class="cond muted small">${esc(row.desc || '')} (<input class="f pct-input right ${lc}" data-pct="${row.key}" value="${esc(payPct(c, row))}" inputmode="decimal" title="비율(%)만 직접 수정할 수 있습니다. 금액 자동배분과는 별개의 표시값입니다." ${ro} />%)</td>`;
  }
  if (row.type === 'date') {
    const [y, mo, d] = (c.contractDate || '').split('-');
    return `<td class="lbl">${row.label}</td>
      <td colspan="2" class="datecell">
        ${dateField('y', y, '년', 4)} ${dateField('m', mo, '월', 2)} ${dateField('d', d, '일', 2)}
      </td>`;
  }
  if (row.type === 'site') {
    return `<td class="lbl">${row.label} <span class="req no-print">*</span></td>
      <td colspan="2" class="sitecell">${wrapField('siteAddress', c.siteAddress, 'site')}</td>`;
  }
  return `<td class="lbl empty"></td><td colspan="2" class="empty"></td>`;
}

// 고객 맞춤형 '습식 보일러': 가스 / 기름 중 선택 (화면은 선택칸, 인쇄·PDF는 선택값 글자)
const FUEL_LABEL = { gas: '가스', oil: '기름' };
function isFuelItem(item) { return item.opt === 'floor' && item.priceRule === 'heating'; }
function fuelPrintLabel(item) { return `(${FUEL_LABEL[item.fuel] || '가스·기름'})`; }
function fuelControl(i, item) {
  const dis = editorLocked ? 'disabled' : '';
  const lc = editorLocked ? 'locked' : '';
  const opts = Object.entries(FUEL_LABEL).map(([k, v]) => `<option value="${k}" ${item.fuel === k ? 'selected' : ''}>${v}</option>`).join('');
  return ` <select class="f fuel-sel no-print ${lc}" data-fuel="${i}" title="보일러 연료 선택" ${dis}><option value="">가스/기름 선택</option>${opts}</select>`
    + `<span class="print-only fuel-print" data-fuel-print="${i}"> ${esc(fuelPrintLabel(item))}</span>`;
}

function rightCell(item, i) {
  if (!item) return `<td colspan="3" class="empty"></td>`;
  // 단가: priceEditable 항목은 직접 입력칸(체류형 쉼터 등 단가가 다른 경우), 그 외엔 고정 라벨
  let priceHtml = '';
  if (item.priceEditable) {
    priceHtml = `<span class="item-price price-edit">평당 ${field(`items.${i}.unitPrice`, item.unitPrice, 'price', 'right')}<span class="unit2">만원</span></span>`;
  } else {
    const priceLabel = item.priceLabel ? item.priceLabel : (item.unitPrice !== '' ? `${item.unitPrice}만원` : '');
    priceHtml = priceLabel ? `<span class="item-price">${esc(priceLabel)}</span>` : '';
  }
  return `
    <td class="item-name">
      <span class="item-no">${item.opt ? '·' : `${item.no}.`}</span> ${isFuelItem(item) ? esc(item.name.replace(/\s*\(가스·기름\)$/, '')) + fuelControl(i, item) : esc(item.name)}
      ${priceHtml}
      ${item.unit === '평당' || item.unit === '수량'
        ? `<span class="area-input">${field(`items.${i}.area`, item.area, 'area', 'right')}<span class="unit2">${esc(item.qtyUnit || '평')}</span></span>`
        : ''}
      ${item.unit === '거리' ? moveControls(i, item) : ''}
    </td>
    <td class="amt">${field(`items.${i}.amount`, item.amount, 'amt', 'right')} <span class="unit">만원</span></td>
    <td class="note">${noteField(`items.${i}.note`, item.note)}</td>`;
}

function renderTerms() {
  const ro = editorLocked ? 'readonly' : '';
  const rows = current.terms.map((t, i) => {
    const d = fieldDiff(`terms.${i}`, t);
    return `
    <li class="term-row">
      <textarea class="f term-input${d.changed ? ' diff-new' : ''}" data-term="${i}" rows="1" ${ro}>${esc(t)}</textarea>
      ${d.changed ? d.oldHtml : ''}
      ${editorLocked ? '' : `<button type="button" class="term-del no-print" data-term-del="${i}" title="이 약관 삭제">✕</button>`}
    </li>`;
  }).join('');
  const controls = editorLocked ? '' : `<li class="term-ctrl no-print">
      <button type="button" class="btn tiny" id="term-add">＋ 약관 추가</button>
      <button type="button" class="btn tiny" id="term-reset">기본 약관 복원</button>
    </li>`;
  return rows + controls;
}

function rerenderTerms() {
  const list = document.getElementById('terms-list');
  if (!list) return;
  list.innerHTML = renderTerms();
  bindTerms();
}

function bindTerms() {
  const list = document.getElementById('terms-list');
  if (!list) return;
  list.querySelectorAll('.term-input').forEach((ta) => {
    autoGrow(ta);
    if (editorLocked) return;
    ta.oninput = () => { current.terms[Number(ta.dataset.term)] = ta.value; autoGrow(ta); markDirty(); };
  });
  if (editorLocked) return;
  list.querySelectorAll('[data-term-del]').forEach((b) => {
    b.onclick = () => { current.terms.splice(Number(b.dataset.termDel), 1); rerenderTerms(); markDirty(); };
  });
  const add = document.getElementById('term-add');
  if (add) add.onclick = () => {
    current.terms.push(''); rerenderTerms(); markDirty();
    const inputs = list.querySelectorAll('.term-input');
    if (inputs.length) inputs[inputs.length - 1].focus();
  };
  const reset = document.getElementById('term-reset');
  if (reset) reset.onclick = () => {
    if (confirm('약관을 기본 약관으로 되돌릴까요?\n지금 수정한 약관 내용은 사라집니다.')) { current.terms = defaultTerms(); rerenderTerms(); markDirty(); }
  };
}

// 기타 비용 행에 내용이 하나라도 있는지 (인쇄 시 빈 섹션 숨김용)
function hasExtraCosts(c) {
  return (c.extraCosts || []).some((ec) => String(ec.name || '').trim() !== '' || String(ec.amount || '').trim() !== '');
}

// 기타 비용 행 렌더 (항목명 | 금액 | 삭제)
function renderExtraCosts() {
  return (current.extraCosts || []).map((ec, i) => `
    <tr class="ec-row">
      <td class="ec-name">${field(`extraCosts.${i}.name`, ec.name, 'ec-name-in')}</td>
      <td class="amt">${field(`extraCosts.${i}.amount`, ec.amount, 'amt', 'right')} <span class="unit">만원</span></td>
      <td class="ec-del no-print">${editorLocked ? '' : `<button type="button" class="btn tiny danger" data-ec-del="${i}">삭제</button>`}</td>
    </tr>`).join('');
}

// 입력 필드 생성 (인쇄 시 밑줄/테두리 없는 텍스트처럼 보임)
function field(path, value, cls = '', align = '') {
  const lock = editorLocked ? 'readonly' : '';
  const lc = editorLocked ? 'locked' : '';
  const d = fieldDiff(path, value);
  const input = `<input class="f ${cls} ${align} ${lc} ${d.changed ? 'diff-new' : ''}" data-path="${path}" value="${esc(value)}" ${lock} />`;
  return d.changed ? `<span class="diff-wrap">${input}${d.oldHtml}</span>` : input;
}
// 주소처럼 길 수 있는 한 줄 값: 칸 안에서 줄바꿈되어 전부 보이는 입력칸(Enter 줄바꿈은 막음)
function wrapField(path, value, cls = '') {
  const lock = editorLocked ? 'readonly' : '';
  const lc = editorLocked ? 'locked' : '';
  const d = fieldDiff(path, value);
  const ta = `<textarea class="f wrap ${cls} ${lc} ${d.changed ? 'diff-new' : ''}" data-path="${path}" rows="1" ${lock}>${esc(value)}</textarea>`;
  return d.changed ? `<span class="diff-wrap">${ta}${d.oldHtml}</span>` : ta;
}
// 전시장 (편집기). 현직 영업사원은 명부 소속으로 자동 확정되므로 고정 표시.
// 관리자는 드롭다운으로 재지정 가능 — 단, 명부에 있는 현직 영업사원은 저장 시 서버가 소속으로 되돌림.
// (퇴사·삭제된 영업사원의 옛 계약서처럼 명부에 없는 경우엔 관리자가 고른 전시장이 그대로 저장됨)
function showroomSelect(value) {
  const v = value || '';
  if (canManageList()) {
    const opts = ['<option value="">미지정</option>']
      .concat(SHOWROOMS.map((s) => `<option value="${esc(s)}" ${v === s ? 'selected' : ''}>${esc(s)}</option>`));
    if (v && !SHOWROOMS.includes(v)) opts.push(`<option value="${esc(v)}" selected>${esc(v)}</option>`); // 레거시 값 보존
    return `<select id="showroom-select" class="mb-stage" title="관리자 전시장 재지정 (퇴사 등 명부에 없는 영업사원의 계약 교정용)">${opts.join('')}</select>`;
  }
  return `<span class="mb-fixed" title="전시장은 영업사원 소속에 따라 자동 지정됩니다">${esc(v || '미지정')}</span>`;
}
// 제품 모델명 (편집기). 온라인 카탈로그(MODELS) 기준, 전시장별 그룹(optgroup)으로 분리.
function modelSelect(selectedId) {
  const order = [];
  for (const m of MODELS) if (!order.includes(m.showroom)) order.push(m.showroom);
  const groups = order.map((sr) => {
    const opts = MODELS.filter((m) => m.showroom === sr)
      .map((m) => `<option value="${m.id}" ${selectedId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    return `<optgroup label="${esc(sr)}">${opts}</optgroup>`;
  }).join('');
  return `<select id="model-select" class="mb-stage model-sel${selectedId ? '' : ' empty'}" title="제품 모델명 (온라인 카탈로그 기준)">
      <option value="" ${!selectedId ? 'selected' : ''}>- 선택</option>
      ${isCustom(current) || selectedId === CUSTOM_MODEL.id ? `<option value="${CUSTOM_MODEL.id}" ${selectedId === CUSTOM_MODEL.id ? 'selected' : ''}>${esc(CUSTOM_MODEL.name)} (모델 없음)</option>` : ''}
      ${groups}
    </select>`;
}
// 비고/설명: 여러 줄로 줄바꿈되는 textarea (높이는 내용에 맞춰 자동 조절)
function noteField(path, value) {
  const lock = editorLocked ? 'readonly' : '';
  const lc = editorLocked ? 'locked' : '';
  // 현장답사·협의 후 진행 등 '별도 협의 필요' 주의 문구는 다른 색으로 강조
  const hl = /협의\s*후\s*진행|현장\s*답사|현장답사|정화조/.test(value || '') ? ' note-hl' : '';
  const d = fieldDiff(path, value);
  const ta = `<textarea class="f note ${lc}${hl}${d.changed ? ' diff-new' : ''}" data-path="${path}" rows="1" ${lock}>${esc(value)}</textarea>`;
  return d.changed ? `<span class="diff-wrap">${ta}${d.oldHtml}</span>` : ta;
}
// 내용 길이에 맞춰 textarea 높이 자동 조절
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = (el.scrollHeight + 2) + 'px';
}
// 이동 설치비: 거리 구간 선택(드롭다운). 선택 시 금액 자동 입력. 인쇄용 라벨 별도 표시.
function moveControls(i, item) {
  const dis = editorLocked ? 'disabled' : '';
  const lc = editorLocked ? 'locked' : '';
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  const catOpts = MOVE_OPTIONS.categories.map((c) =>
    `<option value="${c.key}" ${item.moveCategory === c.key ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
  const tierOpts = moveTierOptions(item);
  const showTruck = !!(cat && cat.truck);
  return `<span class="move-input">
      <select class="f dist no-print ${lc}" data-move-cat="${i}" ${dis}>
        <option value="">종류 선택</option>${catOpts}
      </select>
      <select class="f dist no-print ${lc}" data-move-tier="${i}" ${dis}>
        <option value="">거리 선택</option>${tierOpts}
      </select>
      <label class="move-truck no-print" data-move-truck-wrap="${i}" style="${showTruck ? '' : 'display:none'}">
        일반트럭 추가
        <select class="f dist no-print ${lc}" data-move-truck="${i}" ${dis}>
          ${moveTruckOptions(item)}
        </select>
      </label>
      <label class="move-truck no-print" data-move-lowbed-wrap="${i}" style="${showTruck ? '' : 'display:none'}">
        저상용 트럭 추가
        <select class="f dist no-print ${lc}" data-move-lowbed="${i}" ${dis}>
          ${moveLowbedOptions(item)}
        </select>
      </label>
      <span class="move-print print-only" data-move-print="${i}">${esc(movePrintLabel(item))}</span>
    </span>`;
}

// 인쇄/확정 시 표시할 이동 설치비 선택 요약 라벨
function movePrintLabel(item) {
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  if (!cat || !item.tier) return '';
  let s = `${cat.label} · ${item.tier}`;
  const qty = moveTruckQty(item);
  if (cat.truck && qty > 0) s += ` · 일반트럭 ${qty}대 추가`;
  const lq = moveLowbedQty(item);
  if (lq > 0) s += ` · 저상용트럭 ${lq}대 추가`;
  return s;
}

// 일반트럭 추가 옵션 — 대수별 추가금액 함께 표시
function moveTruckOptions(item) {
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  const tier = cat && cat.tiers.find((t) => t.label === item.tier);
  const add = (tier && tier.truckAdd) || 0;
  const qty = moveTruckQty(item);
  return [0, 1, 2, 3, 4, 5].map((n) =>
    `<option value="${n}" ${qty === n ? 'selected' : ''}>${n === 0 ? '없음' : n + '대'}${add && n ? ` (+${fmtMan(add * n)}만원)` : ''}</option>`).join('');
}
// 저상용 트럭 추가 옵션 — 대수별 추가금액 함께 표시
function moveLowbedOptions(item) {
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  const tier = cat && cat.tiers.find((t) => t.label === item.tier);
  const add = (tier && tier.lowbedAdd) || 0;
  const qty = moveLowbedQty(item);
  return [0, 1, 2, 3, 4, 5].map((n) =>
    `<option value="${n}" ${qty === n ? 'selected' : ''}>${n === 0 ? '없음' : n + '대'}${add && n ? ` (+${fmtMan(add * n)}만원)` : ''}</option>`).join('');
}

// 거리 선택 옵션 — 선택한 종류의 기본요금을 함께 표시(작성 시 금액이 보이도록)
function moveTierOptions(item) {
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory) || MOVE_OPTIONS.categories[0];
  return cat.tiers.map((t) =>
    `<option value="${esc(t.label)}" ${item.tier === t.label ? 'selected' : ''}>${esc(t.label)} · ${fmtMan(t.base)}만원</option>`).join('');
}

// 이동 설치비 선택 변경 시 금액·표시 갱신
function updateMoveFee(i) {
  const item = current.items[i];
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  // 트럭옵션 없는 종류면 트럭 선택 숨김 + 선택 해제
  const showTruck = !!(cat && cat.truck);
  const wrap = app.querySelector(`[data-move-truck-wrap="${i}"]`);
  if (wrap) wrap.style.display = showTruck ? '' : 'none';
  const lbWrap = app.querySelector(`[data-move-lowbed-wrap="${i}"]`);
  if (lbWrap) lbWrap.style.display = showTruck ? '' : 'none';
  if (!showTruck) { item.truckQty = 0; item.lowbedQty = 0; }
  // 종류가 바뀌면 거리 옵션 금액 표시 갱신(선택값 유지)
  const tierSel = app.querySelector(`[data-move-tier="${i}"]`);
  if (tierSel) { const cur = tierSel.value; tierSel.innerHTML = `<option value="">거리 선택</option>` + moveTierOptions(item); tierSel.value = cur; }
  // 트럭 대수별 추가금액 표시 갱신(거리에 따라 단가 달라짐, 선택값 유지)
  const truckSel = app.querySelector(`[data-move-truck="${i}"]`);
  if (truckSel) { const cur = truckSel.value; truckSel.innerHTML = moveTruckOptions(item); truckSel.value = cur; }
  const lowbedSel = app.querySelector(`[data-move-lowbed="${i}"]`);
  if (lowbedSel) { const cur = lowbedSel.value; lowbedSel.innerHTML = moveLowbedOptions(item); lowbedSel.value = cur; }
  // 금액 계산 → 금액칸 반영
  const fee = computeMoveFee(item);
  item.amount = fee === '' ? '' : fee;
  const amtInp = app.querySelector(`input[data-path="items.${i}.amount"]`);
  if (amtInp) amtInp.value = fee === '' ? '' : fmtMan(fee);
  // 인쇄 라벨 갱신
  const printEl = app.querySelector(`[data-move-print="${i}"]`);
  if (printEl) printEl.textContent = movePrintLabel(item);
  updateTotals();
  markDirty();
}
function dateField(part, value, suffix, size) {
  const lock = editorLocked ? 'readonly' : '';
  const lc = editorLocked ? 'locked' : '';
  return `<input class="f date ${part} ${lc}" data-date="${part}" value="${esc(value || '')}" size="${size}" placeholder="${suffix === '년' ? '____' : '__'}" ${lock} /><span class="unit3">${suffix}</span>`;
}

// ---------- 전자 서명 ----------
// 서명 슬롯: 서명 전에는 "✎ 서명" 버튼(화면) + 인쇄용 "(인)", 서명 후에는 서명 이미지
function signSlot(party) {
  return `<span class="sign-host" id="sign-host-${party}" data-sign-host="${party}">${signSlotInner(party)}</span>`;
}

function signSlotInner(party) {
  // 공급자(대표)는 별도 서명 없이 법인 인감 도장 이미지를 자동 표시 (이미지 없으면 '(인)')
  if (party === 'supplier') {
    return `<span class="sig-wrap seal-wrap">
        <img class="seal-img" src="${esc(SUPPLIER.sealImage)}" alt="법인 인감"
             onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" />
        <span class="seal seal-fallback" style="display:none">(인)</span>
      </span>`;
  }
  const sig = current.signatures?.[party] || {};
  if (sig.image) {
    const clickable = editorLocked ? '' : `data-sign="${party}"`;
    const title = editorLocked ? '확정·봉인됨' : '클릭하여 다시 서명';
    return `<span class="sig-wrap signed ${editorLocked ? 'locked' : ''}" ${clickable} title="${title}">
        <img class="sig-img" src="${esc(sig.image)}" alt="서명" />
        ${sig.signedAt ? `<span class="sig-date no-print">${esc(fmtSignDate(sig.signedAt))} 전자서명</span>` : ''}
      </span>`;
  }
  if (editorLocked) return `<span class="seal">(인)</span>`;
  return `<button type="button" class="sig-btn no-print" data-sign="${party}">✎ 서명</button><span class="seal print-only">(인)</span>`;
}

function fmtSignDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 서명 슬롯에 클릭 이벤트 연결 (서명 패드 열기)
function bindSign(scope) {
  scope.querySelectorAll('[data-sign]').forEach((el) => {
    el.onclick = () => {
      const party = el.dataset.sign;
      openSignaturePad({
        title: party === 'supplier' ? '공급자(대표) 전자 서명' : '계약자(건축주) 전자 서명',
        initial: current.signatures?.[party]?.image || '',
        onSave: (dataUrl) => {
          current.signatures[party] = dataUrl
            ? { image: dataUrl, signedAt: new Date().toISOString(), agent: navigator.userAgent }
            : { image: '', signedAt: '', agent: '' };
          markDirty();
          const host = document.getElementById('sign-host-' + party);
          if (host) { host.innerHTML = signSlotInner(party); bindSign(host); }
        },
      });
    };
  });
}

// ---------- 신분증 첨부 ----------
// 신분증은 계약금 입금 후 받는 내부 보관 자료 → 확정(잠금) 여부와 무관하게 언제든 추가/삭제 가능,
// 무결성 봉인 해시에서도 제외됨(model.js computeIntegrityHash). 인쇄에는 나오지 않음(no-print).
const ID_MAX_DIM = 1600;   // 저장 시 이미지 최대 가로/세로 픽셀 (신분증 판독에 충분)
const ID_QUALITY = 0.82;   // JPEG 압축 품질

function renderIdCards() {
  const grid = document.getElementById('idcard-grid');
  if (!grid) return;
  const cards = current.idCards || [];
  if (!cards.length) {
    grid.innerHTML = `<p class="ic-empty muted small">첨부된 신분증·사업자등록증이 없습니다. <b>＋ 첨부 추가</b>로 이미지·PDF를 올려 보관하세요.</p>`;
    return;
  }
  grid.innerHTML = cards.map((card, i) => {
    const src = card.data || card.image || '';               // 신버전(data)·구버전(image) 호환
    const isImg = card.kind ? card.kind === 'image' : !!card.image;
    const pdf = !isImg && isPdfAttachment(card);
    return `
    <div class="ic-card" data-ic="${i}">
      ${isImg
        ? `<img class="ic-thumb" src="${esc(src)}" alt="첨부 ${i + 1}" data-ic-view="${i}" title="클릭하면 크게 보기" />`
        : `<div class="ic-thumb ic-file" data-ic-view="${i}" title="클릭하면 ${pdf ? '미리보기' : '내려받기'}"><span class="ic-file-ic">${pdf ? '📕' : '📄'}</span><span class="ic-file-ext">${esc(((card.name || '').split('.').pop() || 'FILE').toUpperCase())}</span></div>`}
      <input class="ic-label" data-ic-label="${i}" value="${esc(card.label || '')}" placeholder="라벨(예: 신분증 앞면 / 사업자등록증)" />
      <div class="ic-meta muted small">${esc(card.name || '')}${card.uploadedAt ? `${card.name ? ' · ' : ''}${esc(fmtSignDate(card.uploadedAt))}` : ''}</div>
      <button type="button" class="btn tiny danger ic-del" data-ic-del="${i}">삭제</button>
    </div>`;
  }).join('');
}

function bindIdCards() {
  const input = document.getElementById('idcard-input');
  const grid = document.getElementById('idcard-grid');
  if (!input || !grid) return;

  input.onchange = async () => {
    const files = [...(input.files || [])]; // 이미지 + PDF(사업자등록증) 모두 허용
    input.value = ''; // 같은 파일 다시 선택 가능하도록 초기화
    if (!files.length) return;
    const addBtn = document.querySelector('.ic-add-btn');
    if (addBtn) addBtn.classList.add('busy');
    try {
      for (const file of files) {
        try {
          const item = await fileToAttachment(file, ID_MAX_DIM, ID_QUALITY);
          (current.idCards ||= []).push({ ...item, label: '', uploadedAt: new Date().toISOString() });
        } catch (err) {
          alert(`"${file.name}" 처리 실패: ${err.message}`);
        }
      }
      current.idCount = current.idCards.length;
      renderIdCards();
      bindIdCards();
      markDirty();
    } finally {
      if (addBtn) addBtn.classList.remove('busy');
    }
  };

  grid.querySelectorAll('[data-ic-view]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.icView);
      const card = current.idCards?.[i];
      if (!card) return;
      const src = card.data || card.image || '';
      const isImg = card.kind ? card.kind === 'image' : !!card.image;
      const title = card.label || card.name || `첨부 ${i + 1}`;
      if (isImg) openImageViewer(src, title);
      else if (isPdfAttachment(card)) openPdfViewer(src, title);
      else downloadData(src, card.name || `첨부_${i + 1}`);
    };
  });
  grid.querySelectorAll('[data-ic-label]').forEach((inp) => {
    inp.oninput = () => {
      const i = Number(inp.dataset.icLabel);
      if (current.idCards?.[i]) { current.idCards[i].label = inp.value; markDirty(); }
    };
  });
  grid.querySelectorAll('[data-ic-del]').forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.icDel);
      if (!confirm('이 첨부를 삭제할까요?')) return;
      current.idCards.splice(i, 1);
      current.idCount = current.idCards.length;
      renderIdCards();
      bindIdCards();
      markDirty();
    };
  });
}

// 첨부 최대 파일 크기 (비이미지 원본 저장 시) 및 첨부 판별 유틸
const ATTACH_FILE_MAX = 5 * 1024 * 1024; // 5MB
function isPdfAttachment(x) {
  return String(x?.data || '').startsWith('data:application/pdf') || /\.pdf$/i.test(x?.name || '');
}

// 업로드 파일 → 저장용 항목 {data,name,kind}. 이미지는 축소 JPEG, 그 외(PDF 등)는 원본(용량 제한).
// 신분증·사업자등록증·협의도면 첨부에서 공통으로 사용.
function fileToAttachment(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const isImage = (file.type || '').startsWith('image/');
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
    if (!isImage) {
      if (file.size > ATTACH_FILE_MAX) {
        return reject(new Error(`파일이 너무 큽니다(${(file.size / 1048576).toFixed(1)}MB). 5MB 이하로 줄여 주세요.`));
      }
      reader.onload = () => resolve({ data: reader.result, name: file.name, kind: 'file' });
      reader.readAsDataURL(file);
      return;
    }
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('이미지를 열 수 없습니다.'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; // 투명 배경(PNG) 대비 흰 바탕
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ data: canvas.toDataURL('image/jpeg', quality), name: file.name, kind: 'image' });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// 첨부 이미지 크게 보기 (오버레이)
function openImageViewer(src, title = '신분증') {
  const overlay = document.createElement('div');
  overlay.className = 'img-viewer-overlay no-print';
  overlay.innerHTML = `
    <div class="img-viewer">
      <div class="iv-head">
        <span class="iv-title">${esc(title)}</span>
        <a class="btn tiny" href="${esc(src)}" download="${esc(title)}.jpg">내려받기</a>
        <button class="btn tiny iv-x" type="button" aria-label="닫기">✕</button>
      </div>
      <img class="iv-img" src="${esc(src)}" alt="${esc(title)}" />
    </div>`;
  document.body.appendChild(overlay);
  const close = () => { window.removeEventListener('keydown', onKey); overlay.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onKey);
  overlay.querySelector('.iv-x').onclick = close;
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
}

// ---------- 협의도면 첨부 ----------
// 신분증과 동일하게 내부 보관 자료(확정 여부 무관·봉인 제외·인쇄 제외). 이미지는 축소 저장, PDF 등은 원본 저장.
const DRAW_MAX_DIM = 2200;               // 도면 이미지 최대 픽셀 (신분증보다 크게 — 세부 판독)
const DRAW_QUALITY = 0.85;               // JPEG 압축 품질

function renderDrawings() {
  const grid = document.getElementById('drawing-grid');
  if (!grid) return;
  const items = current.drawings || [];
  if (!items.length) {
    grid.innerHTML = `<p class="ic-empty muted small">첨부된 협의도면이 없습니다. <b>＋ 도면 추가</b>로 이미지·PDF를 올려 보관하세요.</p>`;
    return;
  }
  grid.innerHTML = items.map((d, i) => `
    <div class="ic-card" data-dw="${i}">
      ${d.kind === 'image'
        ? `<img class="ic-thumb" src="${esc(d.data)}" alt="도면 ${i + 1}" data-dw-view="${i}" title="클릭하면 크게 보기" />`
        : `<div class="ic-thumb ic-file" data-dw-view="${i}" title="클릭하면 ${isPdfAttachment(d) ? '미리보기' : '내려받기'}"><span class="ic-file-ic">${isPdfAttachment(d) ? '📕' : '📄'}</span><span class="ic-file-ext">${esc(((d.name || '').split('.').pop() || 'FILE').toUpperCase())}</span></div>`}
      <input class="ic-label" data-dw-label="${i}" value="${esc(d.label || '')}" placeholder="라벨(예: 1층 평면도)" />
      <div class="ic-meta muted small">${esc(d.name || '')}${d.uploadedAt ? ` · ${esc(fmtSignDate(d.uploadedAt))}` : ''}</div>
      <button type="button" class="btn tiny danger ic-del" data-dw-del="${i}">삭제</button>
    </div>`).join('');
}

function bindDrawings() {
  const input = document.getElementById('drawing-input');
  const grid = document.getElementById('drawing-grid');
  const btn3d = document.getElementById('dw-3d-btn');
  if (btn3d) btn3d.onclick = openPlanner;
  const btnMat = document.getElementById('dw-mat-btn');
  if (btnMat) btnMat.onclick = openMaterials;
  if (!input || !grid) return;

  input.onchange = async () => {
    const files = [...(input.files || [])];
    input.value = '';
    if (!files.length) return;
    const addBtn = document.querySelector('.dw-add-btn');
    if (addBtn) addBtn.classList.add('busy');
    try {
      for (const file of files) {
        try {
          const item = await fileToDrawing(file);
          (current.drawings ||= []).push({ ...item, label: '', uploadedAt: new Date().toISOString() });
        } catch (err) {
          alert(`"${file.name}" 처리 실패: ${err.message}`);
        }
      }
      current.drawingCount = current.drawings.length;
      renderDrawings();
      bindDrawings();
      markDirty();
    } finally {
      if (addBtn) addBtn.classList.remove('busy');
    }
  };

  grid.querySelectorAll('[data-dw-view]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.dwView);
      const d = current.drawings?.[i];
      if (!d) return;
      const title = d.label || d.name || `도면 ${i + 1}`;
      if (d.kind === 'image') openImageViewer(d.data, title);
      else if (isPdfAttachment(d)) openPdfViewer(d.data, title);   // PDF는 앱 내 미리보기
      else downloadData(d.data, d.name || `도면_${i + 1}`);        // 그 외 파일은 내려받기
    };
  });
  grid.querySelectorAll('[data-dw-label]').forEach((inp) => {
    inp.oninput = () => {
      const i = Number(inp.dataset.dwLabel);
      if (current.drawings?.[i]) { current.drawings[i].label = inp.value; markDirty(); }
    };
  });
  grid.querySelectorAll('[data-dw-del]').forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.dwDel);
      if (!confirm('이 협의도면 첨부를 삭제할까요?')) return;
      current.drawings.splice(i, 1);
      current.drawingCount = current.drawings.length;
      renderDrawings();
      bindDrawings();
      markDirty();
    };
  });
}

// 협의도면 업로드 → 공통 fileToAttachment 사용(도면은 세부 판독 위해 더 큰 해상도)
function fileToDrawing(file) {
  return fileToAttachment(file, DRAW_MAX_DIM, DRAW_QUALITY);
}

// 3D 홈플래너 열기 — 계약서 창을 opener로 유지하고, 되돌려 보낼 대상(origin)·계약식별자(cid)를 전달
//   ret=contract 를 넘겨야 홈플래너에 '계약서로 보내기' 버튼이 나타난다(도면·메모를 이 창으로 회신).
function openPlanner() {
  const params = new URLSearchParams({ ret: 'contract', origin: location.origin, cid: String(currentId || 'new') });
  window.open(`${PLANNER_URL}?${params.toString()}`, 'seum3dPlanner');
}

// 자재 선택 페이지 열기 (계약서와 같은 사이트 내 페이지) — origin·cid 전달
function openMaterials() {
  const params = new URLSearchParams({ origin: location.origin, cid: String(currentId || 'new') });
  window.open(`/materials.html?${params.toString()}`, 'seumMaterials');
}

// 이미지(dataURL) 여러 장을 협의도면에 첨부 (축소·압축 파이프라인 통과)
async function attachDrawingImages(shots, source) {
  for (const s of shots) {
    const blob = await (await fetch(s.img)).blob();
    const item = await fileToDrawing(new File([blob], `${s.label}.jpg`, { type: blob.type || 'image/jpeg' }));
    (current.drawings ||= []).push({ ...item, label: s.label, uploadedAt: new Date().toISOString(), source });
  }
  current.drawingCount = current.drawings.length;
  renderDrawings();
  bindDrawings();
  markDirty();
  try { window.focus(); } catch { /* noop */ }
}

// 외부 창(홈플래너·자재선택)에서 postMessage로 보낸 이미지를 협의도면에 자동 첨부
//  - 홈플래너: { type:'SEUM_DESIGN', planImage, view3d, name }  (출처: PLANNER_ORIGIN)
//  - 자재선택: { type:'SEUM_MATERIALS', image, name }           (출처: 같은 사이트)
async function onPlannerMessage(e) {
  const msg = e.data;
  if (!msg) return;
  let shots, source, label;
  if (msg.type === 'SEUM_DESIGN' && e.origin === PLANNER_ORIGIN) {
    const base = msg.name || '홈플래너 도면';
    shots = [
      { img: msg.planImage, label: `${base} · 평면도` },
      { img: msg.view3d, label: `${base} · 3D 투시` },
    ].filter((s) => s.img && String(s.img).startsWith('data:image'));
    source = '3d-planner'; label = '3D 홈플래너 도면';
  } else if (msg.type === 'SEUM_MATERIALS' && e.origin === location.origin) {
    shots = [{ img: msg.image, label: msg.name || '자재 선택표' }]
      .filter((s) => s.img && String(s.img).startsWith('data:image'));
    source = 'materials'; label = '자재 선택표';
  } else {
    return; // 알 수 없는 메시지·출처 무시
  }
  if (!current) { alert('먼저 계약서를 연 상태에서 보내 주세요.'); return; }
  // 홈플래너 건축주 요청사항 메모 → 서비스·기타 내용에 자동 반영
  let noteApplied = false;
  if (source === '3d-planner' && typeof msg.note === 'string' && msg.note.trim()) {
    applyPlannerNote(msg.note.trim());
    noteApplied = true;
  }
  if (!shots.length && !noteApplied) { alert('받은 이미지가 없습니다. 다시 시도해 주세요.'); return; }
  try {
    if (shots.length) await attachDrawingImages(shots, source);
    const parts = [];
    if (shots.length) parts.push(`${label} ${shots.length}장이 협의도면에 첨부`);
    if (noteApplied) parts.push('건축주 메모가 서비스·기타 내용에 반영');
    alert(`${parts.join(' · ')}되었습니다. (저장을 눌러야 최종 보관됩니다)`);
  } catch (err) {
    alert('첨부 실패: ' + (err.message || err));
  }
}

// 홈플래너에서 받은 건축주 요청사항 메모를 '서비스·기타 내용'에 '3D홈플래너 메모' 블록으로 반영.
//   재전송 시 기존 홈플래너 메모 블록을 새 내용으로 교체(중복 누적 방지). 사용자가 직접 쓴 내용은 유지.
const PLANNER_NOTE_TAG = '【3D홈플래너 메모】';
function applyPlannerNote(note) {
  if (!current || !note) return;
  const block = `${PLANNER_NOTE_TAG}\n${note}`;
  let ex = String(current.extraNotes || '');
  const re = /【3D홈플래너 메모】[\s\S]*?(?=\n\n(?!【3D홈플래너 메모】)|$)/;   // 기존 블록(빈 줄 전까지)
  if (re.test(ex)) ex = ex.replace(re, block);
  else ex = ex.trim() ? `${ex.trim()}\n\n${block}` : block;
  current.extraNotes = ex;
  const ta = document.querySelector('textarea[data-path="extraNotes"]');
  if (ta) { ta.value = ex; try { if (typeof autoGrow === 'function') autoGrow(ta); } catch { /* noop */ } }
  markDirty();
}

// PDF 앱 내 미리보기 (data URL → Blob URL 로 iframe 렌더 — 브라우저 호환성↑)
function openPdfViewer(dataUrl, title = '도면') {
  let blobUrl = '';
  try {
    const b64 = dataUrl.split(',')[1] || '';
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    blobUrl = URL.createObjectURL(new Blob([arr], { type: 'application/pdf' }));
  } catch { blobUrl = dataUrl; }
  const overlay = document.createElement('div');
  overlay.className = 'img-viewer-overlay no-print';
  overlay.innerHTML = `
    <div class="img-viewer pdf-viewer">
      <div class="iv-head">
        <span class="iv-title">${esc(title)}</span>
        <a class="btn tiny" href="${esc(dataUrl)}" download="${esc(title.endsWith('.pdf') ? title : title + '.pdf')}">내려받기</a>
        <button class="btn tiny iv-x" type="button" aria-label="닫기">✕</button>
      </div>
      <iframe class="iv-pdf" title="${esc(title)}"></iframe>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.iv-pdf').src = blobUrl; // 안전하게 프로퍼티로 지정
  const close = () => {
    window.removeEventListener('keydown', onKey);
    if (blobUrl.startsWith('blob:')) URL.revokeObjectURL(blobUrl);
    overlay.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onKey);
  overlay.querySelector('.iv-x').onclick = close;
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
}

// data URL 파일 내려받기
function downloadData(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// 편집기 관리바에 결제(입금) 정보 표시(있으면) — 클릭하면 계약금·중도금·잔금 장부 수정
function renderDepositInfo() {
  const el = document.getElementById('deposit-info');
  if (!el) return;
  const d = current.deposit;
  const led = d && d.ledger;
  const downGot = led ? bucketReceived(led.down) : depNum(d && d.amount);
  const interimGot = led ? bucketReceived(led.interim) : 0;
  const finalGot = led ? bucketReceived(led.final) : 0;
  const openEdit = () => openPaymentDialog({
    expected: expectedPayments(current.amounts),
    initial: current.deposit || {},
    extra: historyDepositExtra(current),
    onSave: (dep) => { current.deposit = dep; renderDepositInfo(); markDirty(); },
  });
  if (d && (downGot > 0 || d.date)) {
    const extra = [interimGot > 0 ? `중도금 ${fmtMan(interimGot)}만` : '', finalGot > 0 ? `잔금 ${fmtMan(finalGot)}만` : ''].filter(Boolean).join(' · ');
    el.innerHTML = `<button type="button" class="dep-chip" id="deposit-edit" title="결제(입금) 정보 수정">💰 계약금 ${downGot ? fmtMan(downGot) + '만' : '-'}${d.date ? ` · ${esc(d.date)}` : ''}${d.method ? ` · ${esc(d.method)}` : ''}${extra ? ` <span class="dep-chip-extra">+ ${extra}</span>` : ''}</button>`;
    const btn = document.getElementById('deposit-edit');
    if (btn) btn.onclick = openEdit;
  } else {
    el.innerHTML = '';
  }
}

// 인쇄/PDF 저장 — PDF로 저장 시 파일명이 '세움계약서_번호_건축주'로 미리 채워지도록 문서 제목 설정
function printContract() {
  const c = current || {};
  const no = String(c.contractNo || '').trim();
  const name = String(c.client?.name || '').trim();
  const fname = `세움계약서_${no || '무번호'}${name ? '_' + name : ''}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const prev = document.title;
  document.title = fname;
  const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  setTimeout(restore, 60000); // 대화상자 안 뜨는 브라우저 대비 안전 복원
  setTimeout(() => window.print(), 30);
}

// PDF 라이브러리 지연 로드 (버튼 클릭 시에만)
async function ensurePdfLibs() {
  const load = (src) => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('PDF 라이브러리를 불러오지 못했습니다.'));
    document.head.appendChild(s);
  });
  if (!window.html2canvas) await load('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js');
  if (!(window.jspdf && window.jspdf.jsPDF)) await load('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
}

// PDF 미리보기 창 — 확인 후 다운로드
function openPdfPreview(imgDataUrl, fname, onDownload) {
  const overlay = document.createElement('div');
  overlay.className = 'sign-modal-overlay no-print';
  overlay.innerHTML = `
    <div class="sign-modal pdf-preview-modal" role="dialog" aria-modal="true" aria-label="PDF 미리보기">
      <div class="sign-modal-head"><h3>📄 PDF 미리보기</h3><button class="sign-x" type="button" aria-label="닫기">✕</button></div>
      <div class="pdf-preview-body"><img src="${imgDataUrl}" alt="계약서 미리보기" /></div>
      <div class="sign-modal-actions">
        <span class="muted small pdf-fname">${esc(fname)}.pdf</span><span class="grow"></span>
        <button class="btn" data-act="cancel" type="button">취소</button>
        <button class="btn primary" data-act="download" type="button">📥 다운로드</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const done = () => { overlay.remove(); window.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  window.addEventListener('keydown', onKey);
  overlay.querySelector('.sign-x').onclick = done;
  overlay.querySelector('[data-act="cancel"]').onclick = done;
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) done(); });
  overlay.querySelector('[data-act="download"]').onclick = () => { try { onDownload(); } finally { done(); } };
}

// 계약서를 PDF로 만들어 미리보기 후 저장
async function savePdfFile() {
  const el = document.getElementById('contract');
  if (!el) return;
  const btn = document.getElementById('pdf-btn');
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ PDF 만드는 중…'; }
  try {
    await ensurePdfLibs();
    // 인쇄용 도장 미리 로드(캐시) — onclone에서 교체 시 바로 렌더되도록
    await new Promise((res) => { const im = new Image(); im.onload = res; im.onerror = res; im.src = '/img/seal-print.png'; });
    const fullW = Math.max(el.scrollWidth, el.offsetWidth);
    const canvas = await window.html2canvas(el, {
      scale: 2, backgroundColor: '#ffffff', useCORS: true,
      width: fullW, height: el.scrollHeight, windowWidth: fullW,
      onclone: (doc) => {
        const c = doc.getElementById('contract');
        if (!c) return;
        c.classList.add('pdf-mode'); c.style.margin = '0'; c.style.boxShadow = 'none'; c.style.width = fullW + 'px';
        const win = doc.defaultView;
        // html2canvas가 input/textarea를 제대로 못 그리므로 정적 텍스트로 치환 (정렬·굵기 유지)
        c.querySelectorAll('input').forEach((inp) => {
          const st = win.getComputedStyle(inp);
          const sp = doc.createElement('span');
          sp.textContent = inp.value || '';
          const isPct = inp.classList.contains('pct-input');
          sp.style.cssText = `display:inline-block;${isPct ? '' : 'width:' + st.width + ';'}text-align:${st.textAlign};font:${st.font};font-weight:${st.fontWeight};color:#000;vertical-align:baseline;white-space:nowrap;`;
          inp.parentNode.replaceChild(sp, inp);
        });
        c.querySelectorAll('textarea').forEach((ta) => {
          const st = win.getComputedStyle(ta);
          const dv = doc.createElement('div');
          dv.textContent = ta.value || '';
          dv.style.cssText = `width:${st.width};text-align:${st.textAlign};font:${st.font};color:#000;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.3;`;
          ta.parentNode.replaceChild(dv, ta);
        });
        // 법인 도장: mix-blend-mode(multiply)는 캡처가 못 그리므로, 흰배경 제거한 인쇄용 도장으로 교체
        c.querySelectorAll('.seal-img').forEach((img) => { img.src = '/img/seal-print.png'; img.style.mixBlendMode = 'normal'; });
      },
    });
    const { jsPDF } = window.jspdf;
    // 문서 비율에 맞춰 세로/가로 자동 선택 (계약서는 세로형)
    const orient = canvas.width >= canvas.height ? 'l' : 'p';
    const pdf = new jsPDF(orient, 'mm', 'a4');
    const pw = pdf.internal.pageSize.getWidth();
    const ph = pdf.internal.pageSize.getHeight();
    const imgW = pw;
    const imgH = canvas.height * pw / canvas.width;
    const img = canvas.toDataURL('image/png'); // 도장·로고 등 이미지 엣지 보존(PNG)
    if (imgH <= ph + 1) {
      pdf.addImage(img, 'PNG', 0, 0, imgW, imgH);
    } else {
      let pos = 0;
      while (pos < imgH - 1) {
        pdf.addImage(img, 'PNG', 0, -pos, imgW, imgH);
        pos += ph;
        if (pos < imgH - 1) pdf.addPage();
      }
    }
    const c = current || {};
    const no = String(c.contractNo || '').trim();
    const name = String(c.client?.name || '').trim();
    const fname = `세움계약서_${no || '무번호'}${name ? '_' + name : ''}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    // 바로 저장하지 않고 미리보기 → 사용자가 [다운로드] 눌러야 저장
    openPdfPreview(img, fname, () => pdf.save(fname + '.pdf'));
  } catch (err) {
    alert('PDF 저장 실패: ' + (err.message || err) + '\n\n인터넷 연결을 확인하시거나, [🖨 인쇄] → 대상을 "PDF로 저장"으로 바꿔서 저장해 주세요.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prev; }
  }
}

// ---------- 추가 사항·변경 이력 ----------
function renderHistory() {
  const list = document.getElementById('history-list');
  if (!list) return;
  const items = current.history || [];
  if (!items.length) { list.innerHTML = '<p class="muted small history-empty">아직 추가 사항이 없습니다.</p>'; return; }
  list.innerHTML = items.map((h, i) => {
    const methodList = (h.methods && h.methods.length) ? h.methods : (h.method ? [h.method] : []);
    const recvParts = [
      h.recvDate ? `📅 ${esc(h.recvDate)}` : '',
      h.recvTeam ? `🏢 ${esc(h.recvTeam)}` : '',
      h.recvBy ? `👤 ${esc(h.recvBy)}` : '',
    ].filter(Boolean);
    return `
    <div class="history-item ${h.deleted ? 'deleted' : ''}">
      <div class="history-meta"><b>${esc(fmtSignDate(h.at) || '-')}</b> · 기록: ${esc(h.by || '담당자')}${h.deleted ? ` <span class="history-deltag">삭제됨${h.deletedBy ? ' · ' + esc(h.deletedBy) : ''}</span>` : ''}</div>
      <div class="history-body">
        ${h.kind ? `<span class="history-kind-tag">${esc(h.kind === '추가금' ? '계약금 추가금' : h.kind)}</span>` : ''}
        ${h.amount ? `<span class="history-amt">💰 ${esc(fmtMan(h.amount))}만원</span>` : ''}
        ${methodList.map((m) => `<span class="history-method-tag">${esc(m)}</span>`).join('')}
        ${h.text ? `<span class="history-text">${esc(h.text)}</span>` : ''}
      </div>
      ${recvParts.length ? `<div class="history-recv">받음 · ${recvParts.join(' · ')}</div>` : ''}
      ${canEditHistory(h) ? `<button type="button" class="history-del no-print" data-hi="${i}" title="${h.deleted ? '복원' : '삭제(취소선)'}">${h.deleted ? '↺' : '✕'}</button>` : ''}
    </div>`;
  }).join('');
  list.querySelectorAll('[data-hi]').forEach((b) => { b.onclick = () => toggleHistoryDeleted(Number(b.dataset.hi)); });
}

// 이력 저장(즉시 반영) — 확정건도 저장 가능(봉인 해시 제외). 실패 시 revert 호출
async function saveHistory(revert) {
  if (!currentId) { markDirty(); return true; } // 새 계약: 일반 저장 시 함께 저장
  try { await api.update(currentId, current); return true; }
  catch (err) { alert('추가 사항 저장 실패: ' + err.message); if (revert) revert(); return false; }
}

async function addHistoryEntry() {
  const inp = document.getElementById('history-input');
  const amtEl = document.getElementById('history-amount');
  const kindEl = document.getElementById('history-kind');
  const recvDateEl = document.getElementById('history-recv-date');
  const recvTeamEl = document.getElementById('history-recv-team');
  const recvByEl = document.getElementById('history-recv-by');
  const btn = document.getElementById('history-add-btn');
  const text = (inp?.value || '').trim();
  const amount = (amtEl?.value || '').replace(/[^\d.]/g, '');
  const methods = [...document.querySelectorAll('input[name="history-method"]:checked')].map((m) => m.value);
  const kind = kindEl?.value || '';
  const recvDate = recvDateEl?.value || '';
  const recvTeam = (recvTeamEl?.value || '').trim();
  const recvBy = (recvByEl?.value || '').trim();
  if (!text && !amount) { (amtEl || inp)?.focus(); return; }
  const entry = {
    at: new Date().toISOString(),
    by: (me?.name || me?.email || '담당자'),
    kind, amount,
    methods,
    method: methods.join('·'), // 구버전 표시 호환
    recvDate, recvTeam, recvBy,
    text,
  };
  (current.history ||= []).push(entry);
  if (btn) btn.disabled = true;
  const ok = await saveHistory(() => current.history.pop());
  if (btn) btn.disabled = false;
  if (ok) {
    if (inp) inp.value = ''; if (amtEl) amtEl.value = '';
    document.querySelectorAll('input[name="history-method"]:checked').forEach((m) => { m.checked = false; });
    if (recvDateEl) recvDateEl.value = todayYmd();
    if (kindEl) kindEl.value = '계약금 추가금';
    // 구분 초기화(추가금=입금류)에 맞춰 금액/수단 필드 다시 표시
    const pf = document.getElementById('history-pay-fields'); if (pf) pf.style.display = '';
    const mf = document.getElementById('history-method-fields'); if (mf) mf.style.display = '';
    renderHistory();
  }
}

// 이력 편집(삭제/복원) 권한: 관리자 또는 작성 본인
function canEditHistory(h) {
  if (me?.isAdmin) return true;
  const who = (me?.name || me?.email || '');
  return !!who && h.by === who;
}

// 소프트 삭제/복원 — 실제로 지우지 않고 취소선 표시만 토글(기록 보존)
async function toggleHistoryDeleted(i) {
  const h = current.history?.[i];
  if (!h || !canEditHistory(h)) return;
  const prev = { deleted: h.deleted, deletedBy: h.deletedBy, deletedAt: h.deletedAt };
  if (h.deleted) { // 복원
    delete h.deleted; delete h.deletedBy; delete h.deletedAt;
  } else {
    if (!confirm('이 이력에 취소선을 그어 삭제 표시할까요?\n(기록은 완전히 지워지지 않고 보존됩니다)')) return;
    h.deleted = true; h.deletedBy = (me?.name || me?.email || '담당자'); h.deletedAt = new Date().toISOString();
  }
  const ok = await saveHistory(() => { Object.assign(h, prev); if (!prev.deleted) { delete h.deleted; delete h.deletedBy; delete h.deletedAt; } });
  if (ok) renderHistory();
}

// ---------- 편집 이벤트 ----------
function bindEditor() {
  const saveBtn = document.getElementById('save-btn');
  if (saveBtn) saveBtn.onclick = saveContract;
  document.getElementById('print-btn').onclick = () => printContract();
  const pdfBtn = document.getElementById('pdf-btn');
  if (pdfBtn) pdfBtn.onclick = () => savePdfFile();
  bindAccount(app);
  // 진행상태: '확정' 잠금과 무관하게 언제든 변경 가능 (관리용 라벨)
  const stageSel = document.getElementById('stage-select');
  if (stageSel) stageSel.onchange = (e) => {
    const val = e.target.value;
    if (val === 'completed') { // 계약완료 → 결제(입금) 정보 입력 (취소 시 원복)
      const prev = current.stage;
      openPaymentDialog({
        expected: expectedPayments(current.amounts),
        initial: current.deposit || {},
        extra: historyDepositExtra(current),
        onSave: async (dep) => {
          current.deposit = dep;
          current.stage = 'completed';
          current.status = 'confirmed';   // 계약완료 → 자동 확정(봉인)
          current.lockedOnce = true;      // 완료 이력 — 되돌려도 잠금 유지
          await sealContract();
          e.target.className = 'mb-stage stage-completed';
          renderDepositInfo();
          markDirty();
          renderEditor();               // 잠금 상태로 다시 렌더
        },
        onCancel: () => { e.target.value = prev; },
      });
      return;
    }
    // 계약금이 있는데 비계약(협의중·취소 등)으로 되돌리면 환불 여부 확인 → 예면 계약금 표시 제거
    const d = current.deposit;
    const hadDeposit = d && (String(d.amount || '').trim() || d.date);
    if (hadDeposit && !CONTRACTED_STAGES.has(val)) {
      if (confirm('이 계약은 받은 계약금이 있습니다.\n계약금을 돌려주셨나요?\n\n[확인] 환불함 → 계약금 표시를 지웁니다\n[취소] 유지')) {
        current.deposit = {};
        renderDepositInfo();
      }
    }
    current.stage = val;
    e.target.className = `mb-stage stage-${current.stage}`; // 색상 갱신
    markDirty();
  };
  renderDepositInfo();
  // 인허가 구분: 가설축조신고 / 준공용(인허가) — 저장 시 필수
  const permitSel = document.getElementById('permit-select');
  if (permitSel) permitSel.onchange = (e) => {
    current.permitType = e.target.value; // '' | 'temporary' | 'permit'
    e.target.className = `mb-stage permit-${current.permitType || 'none'}`;
    markDirty();
  };
  // 전시장: 드롭다운 선택 → current.showroom 반영
  const showroomSel = document.getElementById('showroom-select');
  if (showroomSel) showroomSel.onchange = (e) => { current.showroom = e.target.value; markDirty(); };
  // 제품 모델명 선택: 모델명(분류·저장용)만 기록 — 입력한 주문내용·금액은 그대로 유지
  const modelSel = document.getElementById('model-select');
  if (modelSel) modelSel.onchange = (e) => {
    if (editorLocked) { e.target.value = current.modelId || ''; return; }
    const id = e.target.value;
    const m = id ? getModel(id) : null;
    current.modelId = id;
    current.modelName = m ? m.name : '';
    e.target.classList.toggle('empty', !id);
    markDirty();
    renderEditor(); // 모델 배지 등 표시 갱신
  };
  const confirmToggle = document.getElementById('status-confirmed');
  if (confirmToggle) confirmToggle.onchange = async (e) => {
    if (e.target.checked) {
      // 확정: 무결성 봉인 후 잠금
      current.status = 'confirmed';
      await sealContract();
    } else {
      // 확정 해제: 봉인 깨짐 경고
      if (!confirm('확정을 해제하면 전자 서명 무결성 봉인이 깨집니다. 내용을 다시 수정하시겠습니까?')) {
        e.target.checked = true;
        return;
      }
      current.status = 'draft';
      current.integrity = { hash: '', sealedAt: '', agent: '' };
    }
    markDirty();
    renderEditor();
  };
  // 수정 잠금 해제: 버튼은 모두에게 보이되, 마스터·관리자만 서명으로 해제 가능.
  // 일반 직원이 누르면 서명창 대신 안내창만 표시.
  const unlockBtn = document.getElementById('edit-unlock-btn');
  if (unlockBtn) unlockBtn.onclick = () => {
    if (!canCeoSign()) {
      alert('계약금을 수령한 계약완료 계약서는 대표이사 서명 권한이 있는 사람만 수정을 승인할 수 있습니다.\n\n대표님과 상의 후 진행 바랍니다.');
      return;
    }
    openSignaturePad({
      title: '대표이사 전자서명 — 계약서 수정 승인',
      note: '대표이사 서명 후 <b>24시간 동안</b> 이 계약서를 수정할 수 있습니다. (24시간이 지나면 다시 잠깁니다)<br>서명하면 그 사이 다른 직원도 함께 수정할 수 있습니다.',
      onSave: async (dataUrl) => {
        if (!dataUrl) return; // 빈 서명이면 취소
        captureOrigSnapshot(); // 수정 전 원본 보존(최초 1회)
        current.editUnlock = { at: new Date().toISOString(), by: (me?.name || me?.email || '관리자'), image: dataUrl };
        // 24시간 수정 창을 바로 저장해 다른 직원도 그 사이 수정할 수 있게 함
        if (currentId) { try { await api.update(currentId, current); } catch (err) { alert('수정 승인 저장 실패: ' + err.message); return; } }
        markDirty();
        renderEditor();
      },
    });
  };

  bindSign(app);
  renderIdCards();
  bindIdCards();
  renderDrawings();
  bindDrawings();
  updateSealBanner();

  app.querySelectorAll('input.f[data-path], textarea.f[data-path]').forEach((inp) => {
    // 주소 등 줄바꿈 입력칸: Enter로 줄을 나누지 않음(값은 한 줄 유지, 표시만 칸 안에서 줄바꿈)
    if (inp.classList.contains('wrap')) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    inp.addEventListener('input', () => {
      const path = inp.dataset.path;
      let v = inp.value;
      if (inp.classList.contains('wrap') && /[\r\n]/.test(v)) { v = v.replace(/[\r\n]+/g, ' '); inp.value = v; } // 붙여넣은 줄바꿈 제거
      // 금액/면적/단가 입력은 숫자(콤마 허용)
      if (inp.classList.contains('amt') || inp.classList.contains('area') || inp.classList.contains('price')) {
        v = v.replace(/[^\d.,]/g, '');
      }
      setPath(current, path, v);
      // 결제 항목을 직접 수정하면 수동 조정 모드로 전환 (자동 배분 중지)
      if (inp.dataset.pay) current.amounts.payManual = true;
      // 주문 항목: 금액을 직접 수정하면 수동 금액 고정, 평수·단가를 고치면 자동 계산 복귀
      const im = path.match(/^items\.(\d+)\.(amount|area|unitPrice)$/);
      if (im) {
        const it = current.items[Number(im[1])];
        if (it) {
          if (im[2] !== 'amount') touchedItems.add(Number(im[1])); // 평수·수량·단가를 고친 항목은 저장된 계약에서도 재계산
          it.amountManual = im[2] === 'amount' ? String(v).trim() !== '' : false;
          // 평당 단가를 직접 입력하면 자동 구간단가보다 그 값 우선(비우면 자동 복귀)
          if (im[2] === 'unitPrice') it.unitPriceManual = String(v).trim() !== '';
        }
      }
      if (inp.tagName === 'TEXTAREA') autoGrow(inp);
      // 비고: '협의 후 진행/현장답사' 등 주의 문구면 강조색 토글
      if (inp.classList.contains('note')) {
        inp.classList.toggle('note-hl', /협의\s*후\s*진행|현장\s*답사|현장답사|정화조/.test(v));
      }
      if (path.startsWith('items.') || path.startsWith('amounts.') || path.startsWith('extraCosts.')) updateTotals();
      markDirty();
    });
  });
  // 습식 보일러: 가스 / 기름 선택
  app.querySelectorAll('select[data-fuel]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.fuel);
      current.items[i].fuel = sel.value;
      const pr = app.querySelector(`[data-fuel-print="${i}"]`);
      if (pr) pr.textContent = ' ' + fuelPrintLabel(current.items[i]);
      markDirty();
    });
  });
  // 이동 설치비: 거리 구간 선택 → 금액 자동 입력
  app.querySelectorAll('select[data-move-cat]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.moveCat);
      current.items[i].moveCategory = sel.value;
      updateMoveFee(i);
    });
  });
  app.querySelectorAll('select[data-move-tier]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.moveTier);
      current.items[i].tier = sel.value;
      updateMoveFee(i);
    });
  });
  app.querySelectorAll('select[data-move-truck]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.moveTruck);
      current.items[i].truckQty = Number(sel.value) || 0;
      updateMoveFee(i);
    });
  });
  app.querySelectorAll('select[data-move-lowbed]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.moveLowbed);
      current.items[i].lowbedQty = Number(sel.value) || 0;
      updateMoveFee(i);
    });
  });

  // 기타 비용: 항목 추가 / 삭제
  const ecAdd = document.getElementById('ec-add');
  if (ecAdd) ecAdd.onclick = () => {
    (current.extraCosts ||= []).push({ name: '', amount: '' });
    markDirty();
    renderEditor();
  };
  app.querySelectorAll('[data-ec-del]').forEach((b) => {
    b.onclick = () => {
      current.extraCosts.splice(Number(b.dataset.ecDel), 1);
      markDirty();
      renderEditor();
    };
  });

  // 약관 편집 바인딩
  bindTerms();

  // 추가 사항·변경 이력 (확정된 계약서도 계속 기록 가능)
  renderHistory();
  const histAdd = document.getElementById('history-add-btn');
  if (histAdd) histAdd.onclick = addHistoryEntry;
  const histAmt = document.getElementById('history-amount');
  if (histAmt) histAmt.addEventListener('input', () => { histAmt.value = histAmt.value.replace(/[^\d.]/g, ''); });
  // 구분이 '변경·기타'류면 금액/수단 입력을 숨김(메모 위주), 입금류면 표시
  const histKind = document.getElementById('history-kind');
  const PAY_KINDS = new Set(['계약금 추가금', '중도금 1차', '중도금 2차', '중도금 3차', '잔금 1차', '잔금 2차', '기타 추가금']);
  const syncHistKindFields = () => {
    const pay = PAY_KINDS.has(histKind?.value || '');
    const pf = document.getElementById('history-pay-fields');
    const mf = document.getElementById('history-method-fields');
    if (pf) pf.style.display = pay ? '' : 'none';
    if (mf) mf.style.display = pay ? '' : 'none';
  };
  if (histKind) { histKind.onchange = syncHistKindFields; syncHistKindFields(); }

  // 결제 항목 퍼센트(%) 수기 수정 — 표시값만 바뀌고 금액 자동배분엔 영향 없음
  app.querySelectorAll('.pct-input').forEach((inp) => {
    if (editorLocked) return;
    inp.oninput = () => {
      inp.value = inp.value.replace(/[^\d.]/g, '');
      current.amounts.payPct = current.amounts.payPct || {};
      current.amounts.payPct[inp.dataset.pct] = inp.value === '' ? '' : Number(inp.value);
      markDirty();
    };
  });

  // 비고 textarea 초기 높이 맞춤 (저장된 내용이 모두 보이도록)
  app.querySelectorAll('textarea.f').forEach(autoGrow);

  // 제품공급가: 직접 입력을 비우고 빠져나가면 주문내용 합계로 복귀
  const supplyInput = app.querySelector('input[data-path="amounts.supplyManual"]');
  if (supplyInput) supplyInput.addEventListener('blur', () => {
    const manualEmpty = current.amounts.supplyManual === '' || current.amounts.supplyManual == null;
    if (manualEmpty) supplyInput.value = fmtMan(current.amounts.itemsSupply);
  });

  // 계약일자 (년/월/일 → contractDate 합성)
  app.querySelectorAll('input.f.date[data-date]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const y = app.querySelector('input.date.y').value.padStart(4, '0').slice(-4);
      const mo = (app.querySelector('input.date.m').value || '').padStart(2, '0');
      const d = (app.querySelector('input.date.d').value || '').padStart(2, '0');
      current.contractDate = `${y}-${mo}-${d}`;
      markDirty();
    });
  });
}

function markDirty() {
  dirty = true;
  const f = document.getElementById('dirty-flag');
  if (f) f.textContent = '● 미저장';
}

// 확정 시점의 계약 내용+서명을 해시로 봉인
async function sealContract() {
  current.integrity = { hash: '', sealedAt: new Date().toISOString(), agent: navigator.userAgent };
  current.integrity.hash = await computeIntegrityHash(current);
}

// 무결성 봉인 상태 배너 (확정 후 변경 여부 검증)
async function updateSealBanner() {
  const contractEl = document.getElementById('contract');
  if (!contractEl) return;
  let banner = document.getElementById('seal-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'seal-banner';
    banner.className = 'seal-banner no-print';
    contractEl.prepend(banner);
  }
  if (current.status === 'confirmed' && current.integrity?.hash) {
    const ok = (await computeIntegrityHash(current)) === current.integrity.hash;
    const when = fmtSignDate(current.integrity.sealedAt);
    banner.className = `seal-banner no-print ${ok ? 'ok' : 'bad'}`;
    banner.innerHTML = ok
      ? `🔒 <b>확정·봉인됨</b> — 확정(${esc(when)}) 이후 내용 변경 없음. 수정하려면 상단 ‘확정’을 해제하세요.`
      : `⚠ <b>무결성 경고</b> — 확정(${esc(when)}) 이후 계약 내용 또는 서명이 변경되었습니다.`;
  } else {
    banner.className = 'seal-banner no-print';
    banner.innerHTML = '';
  }
}

// 자동계산 결과를 화면에 반영
function updateTotals() {
  // 기존 저장 계약(currentId 있음)은 저장 금액 보존, 신규 계약만 단가 규칙 재계산
  recalc(current, { reprice: !currentId, touched: touchedItems });
  app.querySelectorAll('[data-total]').forEach((el) => {
    el.textContent = fmtMan(current.amounts[el.dataset.total]);
  });
  // 제품공급가: 직접 입력값이 없으면 주문내용 금액 합계를 실시간 반영
  const supplyInput = app.querySelector('input[data-path="amounts.supplyManual"]');
  if (supplyInput && document.activeElement !== supplyInput) {
    const manualEmpty = current.amounts.supplyManual === '' || current.amounts.supplyManual == null;
    if (manualEmpty) supplyInput.value = fmtMan(current.amounts.itemsSupply);
  }
  // 자동계산 항목(평당·요금규칙·거리)은 금액칸도 자동 갱신
  current.items.forEach((it, i) => {
    if (it.unit === '평당' || it.unit === '수량' || it.priceRule || it.unit === '거리') {
      const inp = app.querySelector(`input[data-path="items.${i}.amount"]`);
      if (inp && document.activeElement !== inp) inp.value = fmtMan(it.amount);
    }
    // 추가 선택 옵션: 금액이 없는 행은 미선택(opt-off) → 화면에서 선택한 행만 강조 (인쇄는 전체)
    if (it.opt) {
      const tr = app.querySelector(`tr[data-opt-row="${i}"]`);
      if (tr) tr.classList.toggle('opt-off', !(Number(String(it.amount ?? '').replace(/,/g, '')) > 0));
    }
    // 평당 단가 직접 입력 항목: 구간단가 자동 적용 시 단가 입력칸도 갱신(직접 입력 중/포커스면 유지)
    if (it.priceEditable && !it.unitPriceManual) {
      const pInp = app.querySelector(`input[data-path="items.${i}.unitPrice"]`);
      if (pInp && document.activeElement !== pInp) pInp.value = fmtMan(it.unitPrice);
    }
  });
  // 옵션 묶음·표 전체: 선택된 옵션이 하나도 없으면 인쇄·PDF에서 숨김
  app.querySelectorAll('tbody.opt-body').forEach((tb) => {
    tb.classList.toggle('opt-off', !tb.querySelector('tr.opt-row:not(.opt-off)'));
  });
  const optGrid = document.getElementById('opt-grid');
  if (optGrid) optGrid.classList.toggle('opt-off', !optGrid.querySelector('tr.opt-row:not(.opt-off)'));
  // 자동 배분 모드면 결제 입력칸도 비율대로 갱신 (포커스 중인 칸은 건드리지 않음)
  if (!current.amounts.payManual) {
    ['downPayment', 'interim1', 'interim2', 'interim3', 'balance'].forEach((k) => {
      const inp = app.querySelector(`input[data-pay="${k}"]`);
      if (inp && document.activeElement !== inp) inp.value = fmtMan(current.amounts[k]);
    });
  }
  // 결제 스케줄 안내 + 수동 조정 시 되돌리기 버튼
  let hint = document.getElementById('pay-hint');
  if (!hint) {
    hint = document.createElement('div');
    hint.id = 'pay-hint';
    hint.className = 'pay-hint no-print';
    document.getElementById('contract')?.prepend(hint);
  }
  if (current.amounts.productTotal > 0) {
    const won = manToKorean(current.amounts.productTotal);
    const remain = paymentRemaining(current);
    if (current.amounts.payManual) {
      const balanceNote = Math.abs(remain) < 0.5
        ? `<span class="ok">합계 일치</span>`
        : remain > 0 ? `<span class="warn">미배정 ${fmtMan(remain)}만원</span>`
          : `<span class="warn">${fmtMan(-remain)}만원 초과</span>`;
      hint.innerHTML = `<span class="warn">✎ 결제 금액 수동 조정됨</span> · ${balanceNote} · 제품합계 ${won} <button type="button" class="btn tiny" id="pay-reset"${editorLocked ? ' disabled' : ''}>자동 배분으로 되돌리기</button>`;
      const resetBtn = document.getElementById('pay-reset');
      if (resetBtn) resetBtn.onclick = () => {
        current.amounts.payManual = false;
        markDirty();
        updateTotals();
      };
    } else {
      hint.innerHTML = `<span class="ok">✔ 결제 스케줄 자동 배분</span> 계약금 ${Math.round(payPlanOf(current).down * 100)}% · 중도금1 ${Math.round(payPlanOf(current).interim1 * 100)}% · 중도금2 ${Math.round(payPlanOf(current).interim2 * 100)}% · 중도금3 ${Math.round(payPlanOf(current).interim3 * 100)}% (백만원 단위 내림) · 잔금 나머지 · 제품합계 ${won}`;
    }
  } else {
    hint.innerHTML = '';
  }
  // 제품공급가 옆 빨간 표시 — 결제(계약금+중도금+잔금) 합계가 제품합계와 다르면 차이 금액 안내
  const diffEl = document.getElementById('pay-diff');
  if (diffEl) {
    const remain = current.amounts.productTotal > 0 ? paymentRemaining(current) : 0;
    if (Math.abs(remain) >= 0.5) {
      diffEl.textContent = remain > 0 ? `⚠ 결제 ${fmtMan(remain)}만원 부족` : `⚠ 결제 ${fmtMan(-remain)}만원 초과`;
      diffEl.classList.add('show');
    } else {
      diffEl.textContent = '';
      diffEl.classList.remove('show');
    }
  }
}

// ---------- 저장 ----------
async function saveContract() {
  // 필수 입력 확인: 건축주 이름·생년월일·연락처, 전시장·영업사원·현장주소가 비어있으면 저장 막기
  const required = [
    { key: 'client.name', label: '건축주 이름' },
    { key: 'client.birth', label: '생년월일' },
    { key: 'client.phone', label: '연락처' },
    { key: 'showroom', label: '전시장' },
    { key: 'salesperson', label: '영업사원' },
    { key: 'siteAddress', label: '현장주소' },
  ];
  const getVal = (k) => k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), current);
  const missing = required.filter((r) => !String(getVal(r.key) ?? '').trim());
  if (missing.length) {
    alert(`다음 항목을 작성해 주세요:\n\n· ${missing.map((m) => m.label).join('\n· ')}\n\n건축주 이름·생년월일·연락처, 전시장·영업사원·현장주소·제품 모델명은 필수 입력입니다.`);
    const first = app.querySelector(`[data-path="${missing[0].key}"]`);
    if (first) { first.focus(); first.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return;
  }
  // 인허가 구분(가설축조신고/준공용) 필수 — 선택 안 했으면 저장 막고 안내
  if (current.permitType !== 'temporary' && current.permitType !== 'permit') {
    alert('인허가 구분을 선택해 주세요.\n\n· 컨테이너·체류형쉼터 (가설건축물축조신고)\n· 주택 (준공용 인허가)\n\n둘 중 하나를 반드시 선택해야 저장됩니다.');
    const sel = document.getElementById('permit-select');
    if (sel) { sel.focus(); sel.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return;
  }
  // 제품 모델명 필수 — 온라인 카탈로그에 있는 모델이어야 저장 가능
  if (!current.modelId || !getModel(current.modelId)) {
    alert('제품 모델명을 선택해 주세요.\n\n온라인 카탈로그에 등록된 모델 중에서 선택해야 저장됩니다.');
    const sel = document.getElementById('model-select');
    if (sel) { sel.focus(); sel.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return;
  }
  try {
    recalc(current, { reprice: !currentId, touched: touchedItems });
    // 확정(봉인) 건을 대표 서명으로 수정한 경우: 저장 시 무결성 봉인을 다시 계산
    if (current.status === 'confirmed') await sealContract();
    let saved;
    if (currentId) {
      saved = await api.update(currentId, current);
    } else {
      saved = await api.create(current);
      currentId = saved.id;
      current.contractNo = saved.contract_no;
      history.replaceState(null, '', `#/edit/${saved.id}`);
    }
    dirty = false;
    const f = document.getElementById('dirty-flag');
    if (f) f.textContent = '✔ 저장됨';
    // 계약번호 표시 갱신
    const meta = document.querySelector('.doc-meta');
    if (meta && current.contractNo) meta.innerHTML = `계약번호 <b>${esc(current.contractNo)}</b> <span id="dirty-flag" class="muted">✔ 저장됨</span>`;
  } catch (err) {
    alert('저장에 실패했습니다: ' + err.message);
  }
}

// 저장 안 한 채 창 닫기 경고
window.addEventListener('beforeunload', (e) => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});
