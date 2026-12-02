// Netlify Functions(서버리스) 계약 저장 API — Supabase(PostgreSQL) 영구 저장
// 로컬 개발용 server.js / lib/db.js 와 '동일한 REST 규약'을 구현합니다.
// (프론트엔드는 /api/contracts 를 그대로 호출하므로 수정 불필요)
//
// 필요한 환경변수 (Netlify > Site settings > Environment variables):
//   SUPABASE_URL                 예) https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    Supabase 프로젝트의 service_role 키 (서버 전용, 절대 공개 금지)
//   SUPABASE_ANON_KEY            (선택) 설정하면 로그인 필수 모드가 켜짐 — 브라우저 로그인용 공개 키
//   ADMIN_EMAILS                 (선택) 전체 계약 열람 관리자 이메일, 쉼표로 구분 (예: ceo@seum.com,office@seum.com)
import { createClient } from '@supabase/supabase-js';

// 계약 저장 테이블명. 세움os처럼 이미 `contracts` 테이블이 있는 프로젝트와 통합할 때는
// 충돌을 피하려고 SUPABASE_TABLE=econtracts 로 지정한다. (미설정이면 기존처럼 contracts)
const TABLE = process.env.SUPABASE_TABLE || 'contracts';
// 활동/로그인 기록 테이블 (세움os와 충돌 피하려 econtract_ 접두어). 미설정 시 기본값.
const LOG_TABLE = process.env.SUPABASE_LOG_TABLE || 'econtract_activity_log';
// 잔디(JANDI) 인커밍 웹훅 — 계약완료 시 관리자 알림. 미설정(빈 값)이면 알림 안 보냄.
const JANDI_WEBHOOK = () => (process.env.JANDI_WEBHOOK_URL || '').trim();
async function notifyContractCompleted(data) {
  const url = JANDI_WEBHOOK();
  if (!url) return; // 웹훅 미설정이면 조용히 건너뜀
  try {
    const n = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
    const client = data?.client?.name || '(건축주 미입력)';
    const dep = n(data?.deposit?.amount);
    const extra = (data?.history || []).filter((h) => h && !h.deleted && (h.kind === '계약금 추가금' || h.kind === '추가금')).reduce((a, h) => a + n(h.amount), 0);
    const depTotal = dep + extra;
    const no = data?.contractNo || '';
    const sp = data?.salesperson || '';
    const show = data?.showroom || '';
    const site = data?.siteAddress || '';
    const today = new Date().toISOString().slice(0, 10);
    const desc = [
      no ? `계약번호: ${no}` : '',
      `계약금: ${depTotal ? depTotal.toLocaleString() + '만원' : '미입력'}${extra ? ` (입금 ${dep.toLocaleString()} + 추가금 ${extra.toLocaleString()})` : ''}`,
      `영업사원: ${sp}${show ? ` · ${show}` : ''}`,
      site ? `현장: ${site}` : '',
      `일시: ${today}`,
    ].filter(Boolean).join('\n');
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/vnd.tosslab.jandi-v2+json' },
      body: JSON.stringify({
        body: `✅ 계약완료 — ${client}`,
        connectColor: '#1c7d3c',
        connectInfo: [{ title: `건축주 ${client}`, description: desc }],
      }),
    });
  } catch { /* 알림 실패는 무시(계약 저장엔 영향 없음) */ }
}
// 설계 진행 상태 공유 테이블 (설계OS와 계약번호 기준으로 공유). 미설정 시 기본값.
// 설계 진행 상태: 설계OS(SEUM-Plan-OS)와 공유하는 테이블. 계약 id(ref_id) 기준.
// 설계OS가 design_assignees(source='econtract', ref_id=econtracts.id, design_status)에 저장하므로 동일하게 연동.
const DESIGN_TABLE = process.env.SUPABASE_DESIGN_TABLE || 'design_assignees';
const DESIGN_LOG_TABLE = process.env.SUPABASE_DESIGN_LOG_TABLE || 'design_status_log';
const DESIGN_SOURCE = 'econtract';
// 진행상태 변경 이력 테이블 (전자계약서 전용). 미설정 시 기본값.
const STAGE_LOG_TABLE = process.env.SUPABASE_STAGE_LOG_TABLE || 'econtract_stage_log';
// 계약완료(및 이후) 단계 — 이 단계면 봉인(잠금)으로 간주
const CONTRACTED_STAGE_SET = new Set(['completed', 'design_3d', 'production', 'installing', 'delivered']);
// 확정·봉인 건에서 영업사원이 바꿀 수 있는 '관리용' 필드(본문·봉인은 제외) — 무결성 해시 제외 항목과 동일
const SEAL_EDIT_WHITELIST = ['stage', 'deletedAt', 'modelId', 'modelName', 'idCards', 'idCount', 'drawings', 'drawingCount', 'memo', 'deposit', 'permitRequired', 'permitType', 'history', 'ownerEmail', 'ownerName', 'lockedOnce', 'editUnlock', 'origSnapshot'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ---- 인증(로그인) 설정 ----
const anonKey = () => process.env.SUPABASE_ANON_KEY || '';
const authEnabled = () => !!anonKey(); // 익명키가 설정돼 있으면 로그인 필수 모드
const adminEmails = () =>
  (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

// ---- 전시장 코드/명 정규화 (employees.showroom 영어코드 ↔ 계약서 한글값 매칭용) ----
const SHOWROOM_CODE_TO_KR = {
  magok: '서울마곡지사',
  headquarters: '본사 전시장', showroom1: '1전시장', showroom3: '3전시장',
  ganghwa: '강화전시장', andong: '안동전시장', gwangju: '광주전시장',
};
// 여러 표기(영어코드·한글·레거시)를 하나의 키로 통일
const SHOWROOM_KEY = {
  magok: 'magok', '서울마곡지사': 'magok', '마곡': 'magok', '마곡전시장': 'magok',
  headquarters: 'hq', '본사 전시장': 'hq', '본점': 'hq', '본사': 'hq',
  showroom1: 'sr1', '1전시장': 'sr1', '제1전시장': 'sr1',
  showroom3: 'sr3', '3전시장': 'sr3', '제3전시장': 'sr3',
  ganghwa: 'ganghwa', '강화전시장': 'ganghwa', '강화': 'ganghwa',
  andong: 'andong', '안동전시장': 'andong', '안동': 'andong',
  gwangju: 'gwangju', '광주전시장': 'gwangju', '광주': 'gwangju',
};
function normShowroom(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  return SHOWROOM_KEY[s] || SHOWROOM_KEY[s.toLowerCase()] || s.toLowerCase();
}
// 개인전용 전시장(본인 것만 보임) — 그 외 전시장은 같은 전시장끼리 공유.
// PRIVATE_SHOWROOMS 미설정 시 기본값: headquarters(본사). 전부 공유로 하려면 빈 값('')으로 설정.
function privateShowroomKeys() {
  const raw = process.env.PRIVATE_SHOWROOMS;
  const val = raw === undefined ? 'headquarters' : raw;
  return new Set(val.split(',').map((s) => normShowroom(s)).filter(Boolean));
}
// 이 전시장이 '공유' 전시장인가 (같은 전시장 계약을 서로 볼 수 있는지)
function isSharedShowroom(key) { return !!key && !privateShowroomKeys().has(key); }

// 대표이사 서명 권한이 한 명이라도 지정되어 있는가 (employees.ceo_sign = true). 컬럼이 없으면 false.
async function ceoSignConfigured(supa) {
  try {
    const { count, error } = await supa.from('employees').select('id', { count: 'exact', head: true }).eq('ceo_sign', true);
    return !error && (count || 0) > 0;
  } catch { return false; }
}
// 대표이사 서명(수정 승인 editUnlock · 대표이사 승인 signatures.approval)은 권한자만 기록·변경.
// 권한 없는 사용자가 보낸 값이 기존과 다르면 기존 값으로 되돌린다.
function guardCeoSignatures(data, prev, auth) {
  if (!auth.enabled || auth.canCeoSign || !data) return;
  const key = (o, a, b) => `${(o && o[a]) || ''}|${(o && o[b]) || ''}`;
  if (key(data.editUnlock, 'at', 'image') !== key(prev?.editUnlock, 'at', 'image')) data.editUnlock = prev?.editUnlock;
  const pa = prev?.signatures?.approval;
  if (data.signatures && key(data.signatures.approval, 'signedAt', 'image') !== key(pa, 'signedAt', 'image')) {
    data.signatures = { ...data.signatures, approval: pa || { image: '', signedAt: '', agent: '' } };
  }
}

// 요청의 Bearer 토큰을 검증해 로그인 사용자 컨텍스트를 만든다.
// 인증 미설정(익명키 없음)이면 기존처럼 개방(모두 관리자처럼 전체 접근) — 배포 전 호환/로컬용.
async function authContext(req, supa) {
  if (!authEnabled()) return { enabled: false, user: null, isAdmin: true, canCeoSign: true };
  const hdr = (req.headers.get('authorization') || '');
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  if (!token) return { enabled: true, user: null, isAdmin: false };
  try {
    const { data, error } = await supa.auth.getUser(token);
    if (error || !data?.user) return { enabled: true, user: null, isAdmin: false };
    const email = (data.user.email || '').toLowerCase();
    const meta = { ...(data.user.app_metadata || {}), ...(data.user.user_metadata || {}) };
    let name = meta.name || meta.full_name || meta.username || meta.displayName || '';
    let showroom = '';
    let scope = 'own'; // 뷰어 범위: own(본인만) | showroom(같은 전시장) | all(전체). 미설정=본인만
    // 세움os employees 테이블에서 직원의 전시장·범위 조회 (auth_user_id 우선, 없으면 email)
    let isEmployee = false;
    let roleAdmin = false; // 세움os 권한: role/permission 이 master 또는 admin 이면 관리자 권한(수정해제 등)
    let roleAdminOnly = false; // 관리자(admin)만 — 관리자 페이지 접근용(마스터 제외)
    let ceoSignFlag = null;    // 대표이사 서명 권한(employees.ceo_sign) — 컬럼이 없으면 null
    try {
      let emp = (await supa.from('employees').select('*').eq('auth_user_id', data.user.id).maybeSingle()).data;
      if (!emp && email) emp = (await supa.from('employees').select('*').eq('email', email).maybeSingle()).data;
      if (emp) {
        const code = String(emp.showroom || '').trim();
        showroom = SHOWROOM_CODE_TO_KR[code] || code; // 한글 전시장명으로(자동입력·표시용)
        if (!name && emp.name) name = emp.name;
        const st = String(emp.status || '').toLowerCase();
        isEmployee = !st || st === 'approved' || st === 'active'; // 승인된 직원만 사용 허용
        const sc = String(emp.view_scope || '').trim().toLowerCase();
        if (['own', 'showroom', 'all'].includes(sc)) scope = sc;
        // 세움os 권한(role/permission)이 master·admin 이면 관리자 권한 부여
        const role = String(emp.role || '').trim().toLowerCase();
        const perm = String(emp.permission || '').trim().toLowerCase();
        roleAdmin = ['master', 'admin'].includes(role) || ['master', 'admin'].includes(perm);
        roleAdminOnly = role === 'admin' || perm === 'admin'; // 관리자(admin)만 (마스터 제외)
        if (Object.prototype.hasOwnProperty.call(emp, 'ceo_sign')) ceoSignFlag = emp.ceo_sign === true;
      }
    } catch { /* employees 조회 실패 시 미확인 처리 */ }
    // 대표이사 서명 권한: 관리자 페이지에서 체크한 직원(employees.ceo_sign).
    //  아직 아무도 체크하지 않았거나 컬럼이 없으면 기존처럼 마스터·관리자 권한이 서명 가능(설정 전 잠김 방지).
    let canCeoSign = adminEmails().includes(email) || ceoSignFlag === true;
    if (!canCeoSign && roleAdmin && !(await ceoSignConfigured(supa))) canCeoSign = true;
    return { enabled: true, user: { id: data.user.id, email, name, showroom, scope }, isAdmin: adminEmails().includes(email) || roleAdmin, isAdminPage: adminEmails().includes(email) || roleAdminOnly, isEmployee, canCeoSign };
  } catch {
    return { enabled: true, user: null, isAdmin: false };
  }
}

// 로그인 사용자가 이 계약(showroom·owner·salesperson)을 볼 수 있는가? — 뷰어 범위(scope) 기준
// all=전체, showroom=같은 전시장+본인, own=본인만(기본). 관리자·개방모드는 전체 허용.
function scopeAllows(auth, showroomVal, ownerEmail, salesperson) {
  if (!auth.enabled || auth.isAdmin) return true;
  if (!auth.user) return false;
  const scope = auth.user.scope || 'own';
  if (scope === 'all') return true;
  const isOwn = () => {
    const owner = String(ownerEmail || '').toLowerCase();
    if (owner && owner === auth.user.email) return true; // 소유자 이메일 일치
    const nm = String(auth.user.name || '').trim();
    if (!nm) return false;
    // 공동계약: 영업사원이 쉼표/슬래시로 여러 명이면, 본인 이름이 포함돼도 '본인 계약'으로 인정
    // (전시장이 바뀌어도 본인이 참여한 계약은 계속 보이도록)
    return String(salesperson ?? '').split(/[,\/]/).map((s) => s.trim()).includes(nm);
  };
  if (scope === 'showroom') {
    const vkey = normShowroom(auth.user.showroom);
    if (vkey && normShowroom(showroomVal) === vkey) return true; // 같은 전시장 전체
    return isOwn();
  }
  return isOwn(); // own(기본): 본인 것만
}

// 한 계약(row)을 이 사용자가 볼/수정할 수 있는가?
function canAccess(rowData, salesperson, auth) {
  return scopeAllows(auth, rowData?.showroom, rowData?.ownerEmail, rowData?.salesperson ?? salesperson);
}

// 본문 JSON에서 목록/검색용 요약 컬럼 추출
function summarize(data) {
  return {
    status: data?.status || 'draft',
    client_name: data?.client?.name || '',
    site_address: data?.siteAddress || '',
    showroom: data?.showroom || '',
    salesperson: data?.salesperson || '',
    contract_date: data?.contractDate || '',
    total_amount: num(data?.amounts?.productTotal),
  };
}

// 목록용 요약(작은 jsonb, summary 칸) — 목록 조회 때 이미지가 든 큰 data를 열지 않도록 저장 시 함께 기록.
// 값 형태는 기존 목록 쿼리(data->>…)와 동일하게 문자열(없으면 null)로 맞춘다.
function listSummary(data) {
  const t = (v) => (v == null ? null : String(v));
  const extra = (Array.isArray(data?.history) ? data.history : [])
    .filter((h) => h && !h.deleted && (h.kind === '계약금 추가금' || h.kind === '추가금'))
    .reduce((a, h) => a + num(String(h.amount || '').replace(/[^\d.]/g, '')), 0);
  return {
    stage: t(data?.stage),
    approvalAt: t(data?.signatures?.approval?.signedAt),
    deletedAt: t(data?.deletedAt),
    idCount: t(data?.idCount),
    drawingCount: t(data?.drawingCount),
    memo: t(data?.memo),
    depositDate: t(data?.deposit?.date),
    depositAmount: t(data?.deposit?.amount),
    downPayment: t(data?.amounts?.downPayment),
    permitType: t(data?.permitType),
    modelName: t(data?.modelName),
    lockedOnce: t(data?.lockedOnce),
    ownerEmail: t(data?.ownerEmail),
    clientPhone: t(data?.client?.phone),
    depositExtra: extra || null,
  };
}
// summary 칸이 있는 행 → 기존 목록 응답과 같은 모양
function rowFromSummary(r) {
  const s = r.summary || {};
  return {
    id: r.id, contract_no: r.contract_no, status: r.status, client_name: r.client_name, site_address: r.site_address,
    showroom: r.showroom, salesperson: r.salesperson, contract_date: r.contract_date, total_amount: r.total_amount, updated_at: r.updated_at,
    stage: s.stage ?? null, approval_at: s.approvalAt ?? null, deleted_at: s.deletedAt ?? null,
    id_count: s.idCount ?? null, drawing_count: s.drawingCount ?? null, memo: s.memo ?? null,
    deposit_date: s.depositDate ?? null, deposit_amount: s.depositAmount ?? null, down_payment: s.downPayment ?? null,
    permit_type: s.permitType ?? null, model_name: s.modelName ?? null, locked_once: s.lockedOnce ?? null,
    owner_email: s.ownerEmail ?? null, client_phone: s.clientPhone ?? null,
    ...(s.depositExtra ? { deposit_extra: Number(s.depositExtra) } : {}),
  };
}
// summary 칸 존재 여부(5분 캐시) — SQL로 칸을 추가하기 전에는 기존 방식으로 동작
let summaryColCache = { at: 0, ok: false };
async function hasSummaryColumn(supa) {
  if (Date.now() - summaryColCache.at < 5 * 60 * 1000) return summaryColCache.ok;
  let ok = false;
  try { const { error } = await supa.from(TABLE).select('summary').limit(1); ok = !error; } catch { ok = false; }
  summaryColCache = { at: Date.now(), ok };
  return ok;
}

// 영업사원(이름)의 실제 소속 전시장을 employees 명부에서 조회 → 한글 전시장명 반환.
// 동명이인(2명 이상)·미등록·조회실패 시에는 판단 보류하고 '' 반환(기존 값 유지).
async function showroomOfEmployeeName(supa, name) {
  const nm = String(name || '').trim();
  if (!nm) return '';
  try {
    const { data, error } = await supa.from('employees').select('showroom, name').ilike('name', nm).limit(2);
    if (error || !data || data.length !== 1) return '';
    const code = String(data[0].showroom || '').trim();
    return SHOWROOM_CODE_TO_KR[code] || code || '';
  } catch {
    return '';
  }
}

// 저장 전, 계약서 전시장을 '영업사원의 소속'으로 강제 정렬(가능할 때만).
async function enforceShowroomBySalesperson(supa, data) {
  const derived = await showroomOfEmployeeName(supa, data?.salesperson);
  if (derived) data.showroom = derived; // 영업사원 소속으로 확정 — 모델·수동값보다 우선
}

// 활동/로그인 기록 남기기 — 베스트에포트(실패해도 요청 흐름은 계속, 테이블 없으면 조용히 무시)
async function logEvent(supa, auth, { kind, type, contract, contractId, detail } = {}) {
  try {
    await supa.from(LOG_TABLE).insert({
      kind, type,
      actor_email: auth?.user?.email || '',
      actor_name: auth?.user?.name || '',
      showroom: contract?.showroom || auth?.user?.showroom || '',
      contract_id: contractId != null ? contractId : null,
      contract_no: contract?.contractNo || contract?.contract_no || '',
      client_name: contract?.client?.name || '',
      detail: detail || '',
    });
  } catch { /* 로그 테이블 미생성/실패 — 무시 */ }
}

// 진행상태 변경 이력 남기기 (계약 목록의 진행상태 아래 누적 표시용). 베스트에포트.
async function logStage(supa, auth, contractId, stage) {
  if (!stage || contractId == null) return;
  try {
    await supa.from(STAGE_LOG_TABLE).insert({
      contract_id: contractId,
      stage,
      changed_by: auth?.user?.name || auth?.user?.email || '',
    });
  } catch { /* 진행상태 이력 테이블 없음 — 무시 */ }
}

// 직원 명부 전체를 이름→소속 전시장(KR) 맵으로. (목록 읽을 때 전시장 교정용)
async function employeeShowroomMap(supa) {
  const map = {};
  try {
    const { data } = await supa.from('employees').select('name, showroom');
    for (const e of (data || [])) {
      const nm = String(e.name || '').trim();
      if (!nm) continue;
      const code = String(e.showroom || '').trim();
      map[nm] = SHOWROOM_CODE_TO_KR[code] || code || '';
    }
  } catch { /* 명부 조회 실패 시 교정 안 함 */ }
  return map;
}

async function nextContractNo(supa, year) {
  const prefix = `${year}-`;
  const { data, error } = await supa
    .from(TABLE)
    .select('contract_no')
    .like('contract_no', `${prefix}%`)
    .order('contract_no', { ascending: false })
    .limit(1);
  if (error) throw error;
  let seq = 1;
  if (data && data[0]?.contract_no) {
    const n = parseInt(data[0].contract_no.slice(prefix.length), 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return prefix + String(seq).padStart(4, '0');
}

// 핵심 처리부 (supa·auth 주입형) — 테스트 가능하도록 default export와 분리
export async function handle(req, idParam, supa, auth = { enabled: false, user: null, isAdmin: true }) {
  const id = idParam != null && idParam !== '' ? Number(idParam) : null;
  const method = req.method;

  // 로그인 필수 모드인데 유효한 사용자가 없으면 차단
  if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
  // 등록된(승인된) 직원 계정만 사용 허용 (관리자는 예외)
  if (auth.enabled && auth.user && !auth.isAdmin && !auth.isEmployee) {
    return json({ error: '등록된 직원 계정이 아닙니다. 관리자에게 문의하세요.', code: 'not_employee' }, 403);
  }

  try {
    // ---- 목록 / 생성 (/api/contracts) ----
    if (id === null) {
      if (method === 'GET') {
        const url = new URL(req.url);
        const q = (url.searchParams.get('q') || '').trim();
        const deleted = url.searchParams.get('deleted') === '1';
        const buildListQuery = () => {
          let query = supa
            .from(TABLE)
            .select('id, contract_no, status, stage:data->>stage, approval_at:data->signatures->approval->>signedAt, deleted_at:data->>deletedAt, id_count:data->>idCount, drawing_count:data->>drawingCount, memo:data->>memo, deposit_date:data->deposit->>date, deposit_amount:data->deposit->>amount, down_payment:data->amounts->>downPayment, permit_type:data->>permitType, model_name:data->>modelName, locked_once:data->>lockedOnce, owner_email:data->>ownerEmail, client_name, client_phone:data->client->>phone, site_address, showroom, salesperson, contract_date, total_amount, updated_at')
            .order('created_at', { ascending: false })  // 작성(생성) 순 — 최근 계약이 위로 고정(수정해도 안 바뀜)
            .order('contract_no', { ascending: false }); // 동일 시각 대비 결정적 정렬
          query = deleted ? query.not('data->>deletedAt', 'is', null) : query.is('data->>deletedAt', null);
          if (q) {
            const kw = q.replace(/[%,()]/g, ' ');
            query = query.or(`client_name.ilike.%${kw}%,site_address.ilike.%${kw}%,contract_no.ilike.%${kw}%,showroom.ilike.%${kw}%,salesperson.ilike.%${kw}%`);
          }
          return query;
        };
        // 핵심 컬럼만(JSON 경로 추출 없이) 조회 — 전체 쿼리가 계속 실패할 때 목록이라도 띄우는 폴백
        const buildLiteListQuery = () => {
          let query = supa
            .from(TABLE)
            .select('id, contract_no, status, stage:data->>stage, deleted_at:data->>deletedAt, id_count:data->>idCount, drawing_count:data->>drawingCount, memo:data->>memo, deposit_date:data->deposit->>date, deposit_amount:data->deposit->>amount, down_payment:data->amounts->>downPayment, permit_type:data->>permitType, model_name:data->>modelName, locked_once:data->>lockedOnce, owner_email:data->>ownerEmail, client_name, client_phone:data->client->>phone, site_address, showroom, salesperson, contract_date, total_amount, updated_at')
            .order('created_at', { ascending: false })
            .order('contract_no', { ascending: false });
          query = deleted ? query.not('data->>deletedAt', 'is', null) : query.is('data->>deletedAt', null);
          if (q) {
            const kw = q.replace(/[%,()]/g, ' ');
            query = query.or(`client_name.ilike.%${kw}%,site_address.ilike.%${kw}%,contract_no.ilike.%${kw}%,showroom.ilike.%${kw}%,salesperson.ilike.%${kw}%`);
          }
          return query;
        };
        // 빠른 경로: summary(작은 요약) 칸만 읽어 목록 구성 — 이미지가 든 data를 열지 않아 빠름.
        //  summary가 아직 없는 행(백필 전)만 기존 방식으로 보충.
        let rows = null;
        let summaryMissing = null; // 빠른 경로에서 요약이 없던 행 id (null이면 빠른 경로 미사용)
        if (await hasSummaryColumn(supa)) {
          let sq = supa.from(TABLE)
            .select('id, contract_no, status, client_name, site_address, showroom, salesperson, contract_date, total_amount, updated_at, summary')
            .order('created_at', { ascending: false })
            .order('contract_no', { ascending: false });
          sq = deleted ? sq.not('summary->>deletedAt', 'is', null) : sq.is('summary->>deletedAt', null);
          if (q) {
            const kw = q.replace(/[%,()]/g, ' ');
            sq = sq.or(`client_name.ilike.%${kw}%,site_address.ilike.%${kw}%,contract_no.ilike.%${kw}%,showroom.ilike.%${kw}%,salesperson.ilike.%${kw}%`);
          }
          const { data: sd, error: se } = await sq;
          if (!se) {
            const list = sd || [];
            summaryMissing = list.filter((r) => !r.summary).map((r) => r.id);
            const byId = {};
            for (const r of list) if (r.summary) byId[r.id] = rowFromSummary(r);
            if (summaryMissing.length) {
              const { data: md } = await buildListQuery().in('id', summaryMissing);
              for (const r of md || []) byId[r.id] = r;
            }
            rows = list.map((r) => byId[r.id]).filter(Boolean); // 원래 정렬 유지(요약 없는 삭제 건은 제외됨)
          }
        }
        if (!rows) {
          // 기존 경로(summary 칸이 없거나 실패) — 일시적 DB 오류 대비 1회 재시도
          let { data, error } = await buildListQuery();
          if (error) { await new Promise((r) => setTimeout(r, 300)); ({ data, error } = await buildListQuery()); }
          if (error) {
            // 전체 쿼리가 계속 실패하면 핵심 컬럼만으로라도 목록 표시(일부 열은 비어 보일 수 있음)
            const lite = await buildLiteListQuery();
            if (lite.error) throw error; // 라이트도 실패하면 원래 오류 그대로 500
            data = lite.data;
          }
          rows = data || [];
        }
        // 보조 정보(직원 소속맵·설계배정·설계이력·진행이력·변경이력)를 병렬로 조회 — 순차 지연/타임아웃 방지.
        // 각각 실패해도 목록은 정상 반환(없으면 해당 표시만 생략).
        // 변경이력(history)은 응답이 커서 메인 쿼리에서 분리 — 여기서 '계약금 추가금' 합계만 뽑아 붙인다.
        const safeData = (p) => p.then((r) => (r && !r.error ? r.data : null)).catch(() => null);
        const buildHistoryQuery = () => {
          let hq = supa.from(TABLE).select('id, history:data->history');
          hq = deleted ? hq.not('data->>deletedAt', 'is', null) : hq.is('data->>deletedAt', null);
          return hq;
        };
        const [empMap, dp, lg, sl, hx] = await Promise.all([
          employeeShowroomMap(supa),
          safeData(supa.from(DESIGN_TABLE).select('ref_id, design_status, assignee').eq('source', DESIGN_SOURCE)),
          safeData(supa.from(DESIGN_LOG_TABLE).select('id, ref_id, status, changed_by, changed_at').eq('source', DESIGN_SOURCE).order('changed_at', { ascending: false }).limit(3000)),
          safeData(supa.from(STAGE_LOG_TABLE).select('id, contract_id, stage, changed_by, changed_at').order('changed_at', { ascending: false }).limit(3000)),
          summaryMissing === null ? safeData(buildHistoryQuery())               // 기존 경로: 전체 이력에서 추가금 합계
            : summaryMissing.length ? safeData(buildHistoryQuery().in('id', summaryMissing)) // 요약 없는 행만
            : Promise.resolve(null),                                              // 모두 요약에 추가금 포함
        ]);
        // 계약금 추가금(이력)을 목록 계약금에 합산: 이력의 '계약금 추가금'(기존 '추가금') 금액 합계를 deposit_extra 로 첨부.
        if (hx && hx.length) {
          const extraMap = {};
          for (const h of hx) {
            const arr = Array.isArray(h.history) ? h.history : [];
            const extra = arr
              .filter((e) => e && !e.deleted && (e.kind === '계약금 추가금' || e.kind === '추가금'))
              .reduce((a, e) => a + num(String(e.amount || '').replace(/[^\d.]/g, '')), 0);
            if (extra) extraMap[String(h.id)] = extra;
          }
          for (const r of rows) { const ex = extraMap[String(r.id)]; if (ex) r.deposit_extra = ex; }
        }
        // 전시장 교정: 저장값이 모델 소속 등으로 잘못돼도, 영업사원의 실제 소속으로 목록 표시·권한을 판정
        if (empMap && Object.keys(empMap).length) {
          for (const r of rows) {
            const eff = empMap[String(r.salesperson || '').trim()];
            if (eff) r.showroom = eff;
          }
        }
        // 설계 진행 상태·담당 첨부 (design_assignees, source='econtract', ref_id=계약 id)
        if (dp && dp.length) {
          const dmap = {};
          for (const d of dp) dmap[String(d.ref_id)] = d;
          for (const r of rows) {
            const d = dmap[String(r.id)];
            if (d) { if (d.design_status) r.design_status = d.design_status; if (d.assignee) r.design_assignee = d.assignee; }
          }
        }
        // 설계 상태 변경 이력 첨부 (design_status_log)
        if (lg && lg.length) {
          const lmap = {};
          for (const e of lg) (lmap[String(e.ref_id)] = lmap[String(e.ref_id)] || []).push(e);
          for (const r of rows) { const arr = lmap[String(r.id)]; if (arr) r.design_log = arr; }
        }
        // 진행상태 변경 이력 첨부 (econtract_stage_log)
        if (sl && sl.length) {
          const smap = {};
          for (const e of sl) (smap[String(e.contract_id)] = smap[String(e.contract_id)] || []).push(e);
          for (const r of rows) { const arr = smap[String(r.id)]; if (arr) r.stage_log = arr; }
        }
        // 중복 고객 감지: 같은 연락처가 '다른 전시장' 계약에도 있으면 요약(전시장·담당자·날짜) 첨부
        const phoneMap = {};
        for (const r of rows) {
          const ph = String(r.client_phone || '').replace(/\D/g, '');
          if (ph.length >= 8) (phoneMap[ph] = phoneMap[ph] || []).push(r);
        }
        const withDupes = (r) => {
          const ph = String(r.client_phone || '').replace(/\D/g, '');
          if (ph.length < 8) return r;
          const others = (phoneMap[ph] || []).filter((o) => o.id !== r.id && normShowroom(o.showroom) !== normShowroom(r.showroom));
          if (!others.length) return r;
          const dupes = others.slice(0, 6).map((o) => ({ id: o.id, showroom: o.showroom || '', salesperson: o.salesperson || '', date: o.deposit_date || o.contract_date || '' }));
          return { ...r, dupes };
        };
        // 권한: 뷰어 범위(scope) 기준 — all=전체, showroom=같은 전시장+본인, own=본인만(기본)
        if (auth.enabled && !auth.isAdmin) {
          rows = rows.filter((r) => scopeAllows(auth, r.showroom, r.owner_email, r.salesperson));
          rows = rows.map((r) => { const { owner_email, ...rest } = withDupes(r); return rest; }); // 이메일 제거 + 중복정보 첨부
        } else {
          rows = rows.map(withDupes); // 관리자·개방모드는 owner_email 유지
        }
        return json(rows);
      }

      if (method === 'POST') {
        const data = await req.json().catch(() => null);
        if (!data) return json({ error: '잘못된 요청 형식입니다.' }, 400);
        // 만든 사람(소유자) 기록 — 로그인 사용자 기준
        if (auth.enabled && auth.user) {
          data.ownerEmail = auth.user.email;
          if (auth.user.name && !data.ownerName) data.ownerName = auth.user.name;
        }
        guardCeoSignatures(data, {}, auth); // 대표이사 서명은 권한자만
        const year = data.contractDate?.slice(0, 4) || String(new Date().getFullYear());
        const contractNo = data.contractNo || (await nextContractNo(supa, year));
        await enforceShowroomBySalesperson(supa, data); // 전시장 = 영업사원 소속으로 확정
        const row = { contract_no: contractNo, ...summarize(data), data };
        // 목록용 요약도 함께 저장(summary 칸이 아직 없으면 요약 없이 다시 저장)
        let { data: inserted, error } = await supa.from(TABLE).insert({ ...row, summary: listSummary(data) }).select().single();
        if (error && /summary/i.test(String(error.message || ''))) ({ data: inserted, error } = await supa.from(TABLE).insert(row).select().single());
        if (error) throw error;
        await logEvent(supa, auth, { kind: 'activity', type: 'create', contract: data, contractId: inserted.id, detail: '계약 생성' });
        await logStage(supa, auth, inserted.id, data.stage); // 최초 진행상태 기록
        if (data.stage === 'completed') await notifyContractCompleted({ ...data, contractNo }); // 생성 즉시 계약완료면 알림
        return json({ id: inserted.id, contract_no: inserted.contract_no, ...inserted, data: inserted.data }, 201);
      }
      return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    }

    // ---- 단건 조회 / 수정 / 삭제 (/api/contracts/:id) ----
    if (method === 'GET') {
      const { data: row, error } = await supa.from(TABLE).select('*').eq('id', id).maybeSingle();
      if (error) throw error;
      if (!row) return json({ error: '계약을 찾을 수 없습니다.' }, 404);
      const effGet = await showroomOfEmployeeName(supa, row.salesperson);
      if (effGet && row.data) row.data.showroom = effGet; // 영업사원 소속으로 전시장 교정(권한·표시)
      if (!canAccess(row.data, row.salesperson, auth)) return json({ error: '이 계약을 볼 권한이 없습니다.' }, 403);
      return json({ id: row.id, contract_no: row.contract_no, ...row, data: row.data });
    }

    if (method === 'PUT') {
      let data = await req.json().catch(() => null);
      if (!data) return json({ error: '잘못된 요청 형식입니다.' }, 400);
      // 대상 계약의 현재 소유자 확인 후 권한 검사
      const { data: existing, error: exErr } = await supa.from(TABLE).select('data, salesperson').eq('id', id).maybeSingle();
      if (exErr) throw exErr;
      if (!existing) return json({ error: '계약을 찾을 수 없습니다.' }, 404);
      const effPut = await showroomOfEmployeeName(supa, existing.salesperson);
      if (effPut && existing.data) existing.data.showroom = effPut; // 영업사원 소속으로 전시장 교정 후 권한 판정
      if (!canAccess(existing.data, existing.salesperson, auth)) return json({ error: '이 계약을 수정할 권한이 없습니다.' }, 403);
      // 확정·계약완료(봉인) 건은 영업사원이 본문을 수정하거나 확정을 해제할 수 없음(대표만 가능).
      // 관리용 필드(진행상태·메모·계약금·첨부·이력 등)만 반영하고 본문·봉인은 그대로 유지.
      // 한 번 계약완료(또는 이후)된 건은 협의중 등으로 되돌려도 '완료 이력(lockedOnce)'으로 계속 잠금 유지.
      const wasOrIsCompleted = CONTRACTED_STAGE_SET.has(existing.data?.stage) || CONTRACTED_STAGE_SET.has(data?.stage) || existing.data?.lockedOnce === true;
      // 대표이사 서명 수정 창(24시간) 동안에는 봉인 건이라도 모든 직원이 본문을 수정할 수 있음
      const unlockAt = existing.data?.editUnlock?.at ? new Date(existing.data.editUnlock.at).getTime() : 0;
      const unlockOpen = unlockAt > 0 && (Date.now() - unlockAt) < 24 * 60 * 60 * 1000;
      if (wasOrIsCompleted && !unlockOpen && auth.enabled && !auth.isAdmin) {
        const merged = { ...existing.data };
        for (const f of SEAL_EDIT_WHITELIST) if (f in data) merged[f] = data[f];
        merged.status = existing.data?.status || 'confirmed'; // 확정 해제 불가
        merged.integrity = existing.data?.integrity;           // 봉인 유지
        merged.editUnlock = existing.data?.editUnlock;         // 수정 승인 서명 유지
        data = merged;
      }
      guardCeoSignatures(data, existing.data, auth); // 대표이사 서명(수정 승인·대표이사 승인)은 권한자만
      if (wasOrIsCompleted) data.lockedOnce = true; // 완료 이력 영구 표시(되돌려도 잠금 유지)
      // 소유자(담당자) 정보 규칙:
      //  - 관리자(개방모드 포함): 요청에 담긴 ownerEmail/ownerName 그대로 저장 (담당자 지정·변경 허용)
      //  - 일반 직원: 최초 소유자 유지(가로채기 방지), 없으면 이번 저장자로 귀속
      if (!auth.isAdmin) {
        const existingOwner = existing.data?.ownerEmail;
        if (existingOwner) {
          data.ownerEmail = existingOwner;
          if (existing.data?.ownerName) data.ownerName = existing.data.ownerName;
        } else if (auth.enabled && auth.user) {
          data.ownerEmail = auth.user.email;
          if (auth.user.name && !data.ownerName) data.ownerName = auth.user.name;
        }
      }
      await enforceShowroomBySalesperson(supa, data); // 전시장 = 영업사원 소속으로 확정
      const patch = { ...summarize(data), data, updated_at: new Date().toISOString() };
      // 목록용 요약도 함께 저장(summary 칸이 아직 없으면 요약 없이 다시 저장)
      let { data: updated, error } = await supa.from(TABLE).update({ ...patch, summary: listSummary(data) }).eq('id', id).select().maybeSingle();
      if (error && /summary/i.test(String(error.message || ''))) ({ data: updated, error } = await supa.from(TABLE).update(patch).eq('id', id).select().maybeSingle());
      if (error) throw error;
      if (!updated) return json({ error: '계약을 찾을 수 없습니다.' }, 404);
      // 활동 기록: 휴지통 이동/복원 · 확정 · 일반 수정 구분
      const wasDeleted = !!existing.data?.deletedAt, nowDeleted = !!data.deletedAt;
      const wasConfirmed = existing.data?.status === 'confirmed', nowConfirmed = data.status === 'confirmed';
      let actType = 'update', actDetail = '계약 수정';
      if (!wasDeleted && nowDeleted) { actType = 'delete'; actDetail = '휴지통으로 이동'; }
      else if (wasDeleted && !nowDeleted) { actType = 'restore'; actDetail = '휴지통에서 복원'; }
      else if (!wasConfirmed && nowConfirmed) { actType = 'confirm'; actDetail = '계약서 확정(봉인)'; }
      await logEvent(supa, auth, { kind: 'activity', type: actType, contract: data, contractId: id, detail: actDetail });
      if (existing.data?.stage !== data.stage) await logStage(supa, auth, id, data.stage); // 진행상태 바뀌면 이력 기록
      if (existing.data?.stage !== 'completed' && data.stage === 'completed') await notifyContractCompleted(data); // 계약완료 전환 → 관리자 알림
      return json({ id: updated.id, contract_no: updated.contract_no, ...updated, data: updated.data });
    }

    if (method === 'DELETE') {
      // 영구삭제(휴지통 비우기)는 관리자만 허용
      if (auth.enabled && !auth.isAdmin) return json({ error: '영구삭제는 관리자만 가능합니다.' }, 403);
      const { data: existing, error: exErr } = await supa.from(TABLE).select('data, salesperson').eq('id', id).maybeSingle();
      if (exErr) throw exErr;
      if (existing && !canAccess(existing.data, existing.salesperson, auth)) return json({ error: '이 계약을 삭제할 권한이 없습니다.' }, 403);
      const { error } = await supa.from(TABLE).delete().eq('id', id);
      if (error) throw error;
      await logEvent(supa, auth, { kind: 'activity', type: 'delete', contract: existing?.data, contractId: id, detail: '영구삭제' });
      return json({ ok: true });
    }

    return json({ error: '허용되지 않은 메서드입니다.' }, 405);
  } catch (err) {
    return json({ error: '서버 오류가 발생했습니다.', detail: String(err?.message || err) }, 500);
  }
}

// Supabase 클라이언트 (service_role 키 사용 — RLS 우회, 서버 전용)
function client() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('수퍼베이스 환경변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)가 설정되지 않았습니다.');
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

// 브라우저 로그인에 필요한 공개 설정 (익명키는 공개용이라 노출 안전). 인증 미설정이면 authEnabled:false.
function configResponse() {
  return json({
    authEnabled: authEnabled(),
    supabaseUrl: process.env.SUPABASE_URL || '',
    anonKey: anonKey(),
  });
}

// Netlify Functions 진입점
export default async (req, context) => {
  const path = new URL(req.url).pathname;
  // 공개 설정 — 로그인 화면이 Supabase 주소·익명키를 받아가는 용도 (인증 불필요)
  if (path === '/api/config') return configResponse();

  let supa;
  try {
    supa = client();
  } catch (err) {
    return json({ error: String(err?.message || err) }, 500);
  }

  const auth = await authContext(req, supa);

  // 현재 로그인 사용자 정보 (계정 표시·관리자 여부)
  if (path === '/api/me') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    return json({ email: auth.user?.email || '', name: auth.user?.name || '', showroom: auth.user?.showroom || '', isAdmin: !!auth.isAdmin, isAdminPage: !!auth.isAdminPage, isEmployee: !!auth.isEmployee, canCeoSign: !!auth.canCeoSign, authEnabled: auth.enabled });
  }

  // 로그인(접속) 기록 남기기 — 프론트가 세션당 1회 호출. 로그인한 직원 누구나.
  if (path === '/api/login-log') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (req.method !== 'POST') return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    await logEvent(supa, auth, { kind: 'login', type: 'login', detail: '로그인' });
    return json({ ok: true });
  }

  // 설계 진행 상태 저장 (설계OS와 공유하는 design_assignees 에 upsert, 계약 id 기준). 로그인한 직원 누구나.
  if (path === '/api/design-status') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (req.method !== 'POST') return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    const body = await req.json().catch(() => null);
    const refId = Number(body?.ref_id ?? body?.id);
    const status = String(body?.status || '').trim();
    if (!Number.isFinite(refId) || refId <= 0) return json({ error: '계약 id가 필요합니다.' }, 400);
    const who = auth?.user?.name || auth?.user?.email || '';
    try {
      // 1) 현재 상태 저장 (설계OS DesignStatusCell 과 동일: 같은 행의 담당자·메모는 보존)
      const { error } = await supa.from(DESIGN_TABLE).upsert(
        { source: DESIGN_SOURCE, ref_id: refId, design_status: status },
        { onConflict: 'source,ref_id' }
      );
      if (error) throw error;
      // 2) 변경 이력 누적 (테이블 없으면 무시) — 설계OS와 이력 공유
      try { await supa.from(DESIGN_LOG_TABLE).insert({ source: DESIGN_SOURCE, ref_id: refId, status, changed_by: who || null }); } catch { /* 이력 테이블 없음 — 무시 */ }
      return json({ ok: true, ref_id: refId, status });
    } catch (err) {
      return json({ error: '설계 진행 상태 저장 실패 (공유 테이블 design_assignees 필요)', detail: String(err?.message || err) }, 500);
    }
  }

  // 설계팀 명단 (설계담당 드롭다운용) — employees.team 에 '설계' 포함. 로그인한 직원 누구나.
  if (path === '/api/design-team') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    try {
      const { data, error } = await supa.from('employees').select('name, team').ilike('team', '%설계%').order('name');
      if (error) throw error;
      const names = [...new Set((data || []).map((e) => String(e.name || '').trim()).filter(Boolean))];
      return json(names);
    } catch {
      return json([]); // team 컬럼 없거나 실패 시 빈 목록(미지정만)
    }
  }

  // 설계 담당 저장 (설계OS와 공유하는 design_assignees 에 upsert, 계약 id 기준). 로그인한 직원 누구나.
  if (path === '/api/design-assignee') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (req.method !== 'POST') return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    const body = await req.json().catch(() => null);
    const refId = Number(body?.ref_id ?? body?.id);
    const assignee = String(body?.assignee || '').trim();
    if (!Number.isFinite(refId) || refId <= 0) return json({ error: '계약 id가 필요합니다.' }, 400);
    try {
      const { error } = await supa.from(DESIGN_TABLE).upsert(
        { source: DESIGN_SOURCE, ref_id: refId, assignee: assignee || null },
        { onConflict: 'source,ref_id' }
      );
      if (error) throw error;
      return json({ ok: true, ref_id: refId, assignee });
    } catch (err) {
      return json({ error: '설계 담당 저장 실패 (공유 테이블 design_assignees 필요)', detail: String(err?.message || err) }, 500);
    }
  }

  // 설계 상태 변경 이력 삭제 (관리자 전용) — 설계OS와 동일하게 관리자만 삭제 가능
  if (path === '/api/design-log-delete') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (auth.enabled && !auth.isAdmin) return json({ error: '관리자만 삭제할 수 있습니다.' }, 403);
    if (req.method !== 'POST') return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    const body = await req.json().catch(() => null);
    const logId = Number(body?.id);
    if (!Number.isFinite(logId) || logId <= 0) return json({ error: '이력 id가 필요합니다.' }, 400);
    try {
      const { error } = await supa.from(DESIGN_LOG_TABLE).delete().eq('id', logId);
      if (error) throw error;
      return json({ ok: true, id: logId });
    } catch (err) {
      return json({ error: '이력 삭제 실패', detail: String(err?.message || err) }, 500);
    }
  }

  // 진행상태 변경 이력 삭제 (관리자 전용)
  if (path === '/api/stage-log-delete') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (auth.enabled && !auth.isAdmin) return json({ error: '관리자만 삭제할 수 있습니다.' }, 403);
    if (req.method !== 'POST') return json({ error: '허용되지 않은 메서드입니다.' }, 405);
    const body = await req.json().catch(() => null);
    const logId = Number(body?.id);
    if (!Number.isFinite(logId) || logId <= 0) return json({ error: '이력 id가 필요합니다.' }, 400);
    try {
      const { error } = await supa.from(STAGE_LOG_TABLE).delete().eq('id', logId);
      if (error) throw error;
      return json({ ok: true, id: logId });
    } catch (err) {
      return json({ error: '이력 삭제 실패', detail: String(err?.message || err) }, 500);
    }
  }

  // 활동/로그인 기록 조회 (관리자 전용). ?kind=activity|login, ?from=YYYY-MM-DD&to=YYYY-MM-DD
  if (path === '/api/activity') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (auth.enabled && !auth.isAdmin) return json({ error: '권한이 없습니다.' }, 403);
    const url = new URL(req.url);
    const kind = url.searchParams.get('kind') === 'login' ? 'login' : 'activity';
    const from = url.searchParams.get('from') || '';
    const to = url.searchParams.get('to') || '';
    try {
      let q = supa.from(LOG_TABLE).select('*').eq('kind', kind).order('at', { ascending: false }).limit(500);
      if (from) q = q.gte('at', from);
      if (to) q = q.lte('at', `${to}T23:59:59`);
      const { data, error } = await q;
      if (error) throw error;
      return json(data || []);
    } catch (err) {
      return json({ error: '기록 조회 실패 (활동 로그 테이블이 필요합니다)', detail: String(err?.message || err) }, 500);
    }
  }

  // 영업사원 명부 (로그인한 직원 누구나) — 영업사원 필터 드롭다운용.
  // employees 명부의 전시장 소속 기준. 비관리자는 본인 전시장만, 관리자·개방모드는 전체.
  // 백오피스(마케팅·정산)는 영업팀이 아니므로 제외.
  if (path === '/api/salespeople') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    try {
      const { data, error } = await supa.from('employees').select('*').order('showroom').order('name');
      if (error) throw error;
      const deptOf = (e) => String(
        e.department ?? e.dept ?? e.team ?? e.part ?? e.division ?? e.group ??
        e['부서'] ?? e['팀'] ?? e['소속'] ?? e['부서명'] ?? e['팀명'] ?? ''
      ).trim();
      const BACKOFFICE = ['마케팅', '정산', '경영지원'];
      let list = (data || []).filter((e) => e.name).map((e) => ({
        name: String(e.name).trim(),
        showroom: SHOWROOM_CODE_TO_KR[String(e.showroom || '').trim()] || e.showroom || '',
        department: deptOf(e),
      }));
      // 백오피스 제외 + 전시장(소속) 없는 직원 제외
      list = list.filter((e) => e.showroom && !BACKOFFICE.some((b) => e.department.includes(b)));
      // 비관리자는 본인 전시장만
      if (auth.enabled && !auth.isAdmin && auth.user?.showroom) {
        const my = normShowroom(auth.user.showroom);
        list = list.filter((e) => normShowroom(e.showroom) === my);
      }
      return json(list);
    } catch (err) {
      return json({ error: '영업사원 명부 조회 실패', detail: String(err?.message || err) }, 500);
    }
  }

  // 직원 목록 (관리자 전용) — 담당자 지정·뷰어 범위 설정에 사용
  if (path === '/api/employees') {
    if (auth.enabled && !auth.user) return json({ error: '로그인이 필요합니다.' }, 401);
    if (auth.enabled && !auth.isAdmin) return json({ error: '권한이 없습니다.' }, 403);
    // 뷰어 범위 변경 (관리자 전용): { email, scope: 'own'|'showroom'|'all'|'' }
    if (req.method === 'PUT' || req.method === 'POST') {
      try {
        const body = await req.json().catch(() => null);
        const email = String(body?.email || '').toLowerCase().trim();
        // 대표이사 서명 권한 변경: { email, ceoSign: true|false } — 관리자 페이지(관리자 권한)만
        if (typeof body?.ceoSign === 'boolean') {
          if (auth.enabled && !auth.isAdminPage) return json({ error: '대표이사 서명 권한은 관리자만 변경할 수 있습니다.' }, 403);
          if (!email) return json({ error: '이메일이 필요합니다.' }, 400);
          const { error } = await supa.from('employees').update({ ceo_sign: body.ceoSign }).ilike('email', email);
          if (error) return json({ error: '대표이사 서명 권한 저장 실패 (employees.ceo_sign 컬럼 필요)', detail: String(error.message || error) }, 500);
          return json({ ok: true, email, ceoSign: body.ceoSign });
        }
        let scope = String(body?.scope || '').trim().toLowerCase();
        if (!['own', 'showroom', 'all', ''].includes(scope)) scope = '';
        if (!email) return json({ error: '이메일이 필요합니다.' }, 400);
        const { error } = await supa.from('employees').update({ view_scope: scope || null }).ilike('email', email);
        if (error) throw error;
        return json({ ok: true, email, scope });
      } catch (err) {
        return json({ error: '뷰어 범위 저장 실패 (employees.view_scope 컬럼 필요)', detail: String(err?.message || err) }, 500);
      }
    }
    try {
      const { data, error } = await supa.from('employees').select('*').order('showroom').order('name');
      if (error) throw error;
      // 부서(팀) 컬럼 자동 감지 — 흔한 이름들 중 값이 있는 것 사용
      const deptOf = (e) => String(
        e.department ?? e.dept ?? e.team ?? e.part ?? e.division ?? e.group ??
        e['부서'] ?? e['팀'] ?? e['소속'] ?? e['부서명'] ?? e['팀명'] ?? ''
      ).trim();
      const list = (data || []).filter((e) => e.email).map((e) => ({
        name: e.name || '',
        email: String(e.email).toLowerCase(),
        showroom: SHOWROOM_CODE_TO_KR[String(e.showroom || '').trim()] || e.showroom || '',
        department: deptOf(e),
        scope: (['own', 'showroom', 'all'].includes(String(e.view_scope || '').trim().toLowerCase()) ? String(e.view_scope).trim().toLowerCase() : ''),
        ceoSign: e.ceo_sign === true,
        ceoSignColumn: Object.prototype.hasOwnProperty.call(e, 'ceo_sign'), // 컬럼 존재 여부(없으면 관리자 페이지에 안내)
      }));
      return json(list);
    } catch (err) {
      return json({ error: '직원 목록 조회 실패', detail: String(err?.message || err) }, 500);
    }
  }

  return handle(req, context.params?.id, supa, auth);
};

export const config = {
  path: ['/api/config', '/api/me', '/api/salespeople', '/api/login-log', '/api/design-status', '/api/design-team', '/api/design-assignee', '/api/design-log-delete', '/api/stage-log-delete', '/api/activity', '/api/employees', '/api/contracts', '/api/contracts/:id'],
};
