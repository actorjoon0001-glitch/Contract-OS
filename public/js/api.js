// 서버 REST API 호출 래퍼
import { accessToken, authEnabled, authLost } from './auth.js';

const BASE = '/api/contracts';

async function req(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = await accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && authEnabled()) {
    authLost(); // 세션 만료 → 로그인 화면으로
    throw new Error('로그인이 필요합니다.');
  }
  if (!res.ok) {
    let msg = `오류 (${res.status})`;
    try {
      const j = await res.json();
      if (j.error) msg = j.error;
      if (j.detail) msg += ` [${j.detail}]`; // 서버 상세 원인까지 표시(진단용)
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  list: (q = '', { deleted = false } = {}) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (deleted) params.set('deleted', '1');
    const qs = params.toString();
    return req(`${BASE}${qs ? `?${qs}` : ''}`);
  },
  get: (id, { dup = false } = {}) => req(`${BASE}/${id}${dup ? '?dup=1' : ''}`),
  create: (data) => req(BASE, { method: 'POST', body: JSON.stringify(data) }),
  update: (id, data) => req(`${BASE}/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id) => req(`${BASE}/${id}`, { method: 'DELETE' }),
  me: () => req('/api/me'),
  employees: () => req('/api/employees'),
  salespeople: () => req('/api/salespeople'),
  logLogin: () => req('/api/login-log', { method: 'POST', body: '{}' }),
  setDesignStatus: (refId, status) => req('/api/design-status', { method: 'POST', body: JSON.stringify({ ref_id: refId, status }) }),
  designTeam: () => req('/api/design-team'),
  setDesignAssignee: (refId, assignee) => req('/api/design-assignee', { method: 'POST', body: JSON.stringify({ ref_id: refId, assignee }) }),
  deleteDesignLog: (id) => req('/api/design-log-delete', { method: 'POST', body: JSON.stringify({ id }) }),
  deleteStageLog: (id) => req('/api/stage-log-delete', { method: 'POST', body: JSON.stringify({ id }) }),
  activityLog: (kind = 'activity', { from = '', to = '' } = {}) => {
    const p = new URLSearchParams({ kind });
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    return req(`/api/activity?${p.toString()}`);
  },
  setEmployeeScope: (email, scope) => req('/api/employees', { method: 'PUT', body: JSON.stringify({ email, scope }) }),
  setEmployeeCeoSign: (email, ceoSign) => req('/api/employees', { method: 'PUT', body: JSON.stringify({ email, ceoSign }) }),
};
