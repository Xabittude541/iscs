// ISCS API. Hierarchy: Admin (env) > Branch Admin > Team Lead > Member. Storage: Netlify Blobs.
import { getStore } from '@netlify/blobs';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { planRows } from './lib/roster.mjs';

export const config = { path: '/api/*' };

const ENV = k => process.env[k] || '';
const out = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...h } });
const err = (m, s = 400) => out({ error: m }, s);
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && timingSafeEqual(a, b); };
const sig = p => createHmac('sha256', ENV('SESSION_SECRET')).update(p).digest('base64url');
const hash = (p, salt) => scryptSync(p, salt, 32).toString('hex');
const ss = (x, n = 300) => String(x ?? '').slice(0, n);
const rid = () => randomBytes(6).toString('hex');
const get = async (st, k, d) => (await st.get(k, { type: 'json' })) ?? d;
const adminName = () => ENV('ADMIN_USER').toLowerCase();
const UN = /^[a-z0-9._-]{3,30}$/;
const PWA = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genPw = () => Array.from(randomBytes(10), b => PWA[b % PWA.length]).join('');

const DEF = { lQC: 1, lFT: 1, lEdit: 1, mQC: 0, mBoard: 1 };
const P = (perm, k) => { const p = perm || {}; return k in p ? !!p[k] : !!DEF[k]; };
const QCK = ['bpr', 'cable', 'dev', 'dc', 'rx', 'qcBy', 'qcDate', 'qcNote', 'qcStatus'];
const FTK = ['nap', 'fiber', 'dj'];
const WK = ['status', 'completed', 'assignee'];
const ALLK = ['id', 'ticket', 'team', 'area', 'received', 'completed', 'status', 'priority', 'task', 'assignee', 'fwd', 'notes', ...FTK, ...QCK];

const deptOf = (r, teams) => r.dept || (teams.find(t => t.name === r.team) || {}).branch || '';
const pkt = () => new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 10);
// Workflow: Survey (Installation) > Feasibility (Planning) > Pulling (Hanging/pulling) [> Civil > back] > ONT (Installation) > QC > Completed
const STAGE_DEPT = { Survey: 'Installation', Reverted: 'Installation', ONT: 'Installation', Closed: 'Installation', Feasibility: 'Planning', Pulling: 'Hanging/pulling', Civil: 'Civil', QC: 'QC', Completed: 'QC' };
const NEXT = { Survey: { send: 'Feasibility' }, Reverted: { resurvey: 'Survey', close: 'Closed' }, Feasibility: { feasible: 'Pulling', infeasible: 'Reverted' }, Pulling: { done: 'ONT', civil: 'Civil' }, Civil: { done: 'Pulling' }, ONT: { done: 'QC' }, QC: { pass: 'Completed', fail: 'ONT' } };
const NUM = x => x !== '' && x != null && Number.isFinite(+x) && +x >= 0;

const sess = req => {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)iscs=([^;]+)/);
  if (!m) return null;
  const [p, g] = m[1].split('.');
  if (!p || !g || !eq(sig(p), g)) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
};

// Identity + role are resolved from stored data on every request, so changes apply immediately.
async function who(st, req) {
  const s = sess(req); if (!s) return null;
  if (s.a) return adminName() && s.u === adminName() ? { u: s.u, role: 'admin', label: 'Main Admin (view-only)' } : null;
  const x = (await get(st, 'users', {}))[s.u]; if (!x) return null;
  if (x.branch) {
    const b = (await get(st, 'branches', [])).find(b => b.id === x.branch);
    return b ? { u: s.u, role: 'sadmin', branch: b.id, label: 'Branch Admin • ' + b.name } : null;
  }
  const t = (await get(st, 'teams', [])).find(t => t.id === x.team);
  if (!t || !t.members.includes(x.member)) return null;
  const lead = t.lead === x.member;
  return { u: s.u, role: lead ? 'lead' : 'member', team: t.name, teamId: t.id, branch: t.branch, name: x.member, label: (lead ? 'Team Lead • ' : 'Member • ') + x.member + ' • ' + t.name };
}

async function allInst(st) {
  const { blobs } = await st.list({ prefix: 'i:' }); const res = [];
  for (let i = 0; i < blobs.length; i += 40)
    res.push(...await Promise.all(blobs.slice(i, i + 40).map(b => st.get(b.key, { type: 'json' }))));
  return res.filter(Boolean);
}

// Create/update a login. link = {team,member} or {branch}. Returns error string or null.
function setLogin(us, u, p, link) {
  u = ss(u, 30).trim().toLowerCase(); p = ss(p, 200);
  if (!UN.test(u) || u === adminName()) return 'Invalid username (3-30 chars: a-z 0-9 . _ -)';
  const key = k => JSON.stringify([k.team ?? null, k.member ?? null, k.branch ?? null]);
  const ex = us[u];
  if (ex && key(ex) !== key(link)) return 'Username already taken';
  for (const k of Object.keys(us)) if (k !== u && key(us[k]) === key(link)) delete us[k];
  if (p) {
    if (p.length < 8) return 'Password must be 8+ characters';
    const salt = randomBytes(16).toString('hex'); us[u] = { salt, hash: hash(p, salt), ...(ex?.info ? { info: ex.info } : {}), ...link };
  } else if (ex) us[u] = { ...ex, ...link };
  else return 'Password required for a new login';
  return null;
}

async function upsert(st, me, perm, teams, branches, b) {
  const id = ss(b?.id, 60);
  if (!id || /[\/\s]/.test(id)) return [400, 'Bad id'];
  const old = await st.get('i:' + id, { type: 'json' });
  let keys = null;
  if (me.role === 'sadmin') {
    if (old && deptOf(old, teams) !== me.branch) return [403, 'Not in your department'];
  } else if (me.role === 'lead') {
    if (old && (old.team !== me.team || deptOf(old, teams) !== me.branch)) return [403, 'Other team'];
    if (!old && !P(perm, 'lEdit')) return [403, 'Not allowed to add'];
    keys = [...(P(perm, 'lEdit') ? ['ticket', 'area', 'received', 'priority', 'task', 'notes', 'fwd'] : []), ...WK, ...(P(perm, 'lQC') ? QCK : []), ...(P(perm, 'lFT') ? FTK : [])];
    if (!old) keys.push('team');
  } else {
    if (!old || old.assignee !== me.name || old.team !== me.team || deptOf(old, teams) !== me.branch) return [403, 'Not your task'];
    keys = ['status', 'completed', ...(P(perm, 'mQC') ? QCK : [])];
  }
  if (!old && !/^installation$/i.test(branches.find(x => x.id === me.branch)?.name || '')) return [403, 'Only the Installation department adds new installations'];
  const nb = { ...(old || {}) };
  for (const k of ALLK) if (k in b && (!keys || keys.includes(k) || k === 'id')) nb[k] = ss(b[k]);
  nb.id = id;
  if (!old) { nb.dept = me.branch; nb.stage = 'Survey'; nb.fwdAt = Date.now(); }
  else if (old.team !== nb.team) nb.fwdAt = Date.now();
  if (me.role === 'lead' && !old) nb.team = me.team;
  if (!nb.ticket || !nb.team || !nb.received) return [400, 'ticket, team, received required'];
  const t = teams.find(t => t.name === nb.team);
  if (!t || (me.role === 'sadmin' && t.branch !== me.branch)) return [403, 'Team not in your scope'];
  if (nb.assignee && !t.members.includes(nb.assignee)) return [400, 'Assignee not in team'];
  const dup = (await allInst(st)).find(r => r.id !== id && String(r.ticket).toLowerCase() === nb.ticket.toLowerCase());
  if (dup) return [409, 'Installation ID already exists'];
  await st.setJSON('i:' + id, nb);
  return [200, nb];
}

export default async req => {
  if (ENV('SESSION_SECRET').length < 16) return err('Server not configured: set SESSION_SECRET (16+ chars)', 500);
  const st = getStore({ name: 'iscs', consistency: 'strong' });
  const url = new URL(req.url), route = url.pathname.replace(/^\/api\//, '').replace(/\/$/, ''), m = req.method;
  let body = null;
  if (m === 'POST' || m === 'PUT') {
    if (!(req.headers.get('content-type') || '').includes('application/json')) return err('JSON only', 415);
    try { body = await req.json(); } catch { return err('Bad JSON'); }
    body = body || {};
  }
  try {
    if (route === 'login' && m === 'POST') {
      const u = ss(body.u, 60).trim().toLowerCase(), p = ss(body.p, 200);
      let tok = null;
      if (ENV('ADMIN_USER') && ENV('ADMIN_PASSWORD') && eq(u, adminName()) && eq(p, ENV('ADMIN_PASSWORD'))) tok = { u, a: 1 };
      else { const x = (await get(st, 'users', {}))[u]; if (x && eq(hash(p, x.salt), x.hash)) tok = { u }; }
      if (!tok) { await new Promise(r => setTimeout(r, 600)); return err('Wrong username or password', 401); }
      const pl = Buffer.from(JSON.stringify({ ...tok, exp: Date.now() + 7 * 864e5 })).toString('base64url');
      return out({ ok: 1 }, 200, { 'set-cookie': `iscs=${pl}.${sig(pl)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${7 * 86400}` });
    }
    if (route === 'logout' && m === 'POST') return out({ ok: 1 }, 200, { 'set-cookie': 'iscs=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });

    const me = await who(st, req); if (!me) return err('login', 401);
    const teams = await get(st, 'teams', []), branches = await get(st, 'branches', []), gcfg = await get(st, 'cfg', {});
    const br = branches.find(b => b.id === me.branch), perm = br?.perm || {};

    if (route === 'state' && m === 'GET') {
      const us = await get(st, 'users', {});
      let inst = await allInst(st), tm = teams, bs = branches;
      let users = Object.entries(us).map(([u, x]) => ({ u, team: x.team, member: x.member, branch: x.branch, info: x.info }));
      if (me.role === 'sadmin') {
        tm = teams.filter(t => t.branch === me.branch); const names = new Set(tm.map(t => t.name)), ids = new Set(tm.map(t => t.id));
        inst = inst.filter(r => deptOf(r, teams) === me.branch); users = users.filter(x => ids.has(x.team)); bs = [{ id: br.id, name: br.name, user: br.user }];
      } else if (me.role !== 'admin') {
        tm = teams.filter(t => t.id === me.teamId); bs = [];
        inst = inst.filter(r => deptOf(r, teams) === me.branch && r.team === me.team && (me.role === 'lead' || P(perm, 'mBoard') || r.assignee === me.name));
        users = me.role === 'lead' ? users.filter(x => x.team === me.teamId) : [];
      }
      return out({ me: { u: me.u, role: me.role, team: me.team || '', name: me.name || '', label: me.label, dept: branches.find(b => b.id === me.branch)?.name || '' }, branches: bs.map(b => ({ id: b.id, name: b.name, user: b.user })), teams: tm, cfg: { ...gcfg, perm }, installs: inst, users });
    }
    if (route === 'password' && m === 'POST') {
      if (me.role === 'admin') return err('Change the admin password in Netlify environment variables', 400);
      const us = await get(st, 'users', {}), x = us[me.u], p = ss(body.p, 200);
      if (!x || !eq(hash(ss(body.old, 200), x.salt), x.hash)) return err('Old password is wrong', 403);
      if (p.length < 8) return err('Password must be 8+ characters');
      const salt = randomBytes(16).toString('hex'); us[me.u] = { ...x, salt, hash: hash(p, salt) };
      await st.setJSON('users', us); return out({ ok: 1 });
    }

    // ---- installations ----
    if (route === 'install' && m === 'PUT') {
      if (me.role === 'admin') return err('Main admin is view-only', 403);
      const [s, d] = await upsert(st, me, perm, teams, branches, body); return s === 200 ? out(d) : err(d, s);
    }
    if (route === 'install' && m === 'DELETE') {
      if (me.role !== 'sadmin') return err('Branch admin only', 403);
      const id = ss(url.searchParams.get('id'), 60), r = await st.get('i:' + id, { type: 'json' });
      if (r && deptOf(r, teams) !== me.branch) return err('Not in your department', 403);
      await st.delete('i:' + id); return out({ ok: 1 });
    }


    if (route === 'advance' && m === 'POST') {
      if (me.role === 'admin') return err('Main admin is view-only', 403);
      const id = ss(body.id, 60), rec = await st.get('i:' + id, { type: 'json' });
      if (!rec) return err('Not found', 404);
      const stage = rec.stage || 'Survey', act = ss(body.action, 20), d = body.data || {}, S = k => ss(d[k], 300).trim();
      if (deptOf(rec, teams) !== me.branch) return err('Not in your department', 403);
      if (me.role === 'lead' && rec.team !== me.team) return err('Other team', 403);
      if (me.role === 'member' && (rec.team !== me.team || rec.assignee !== me.name)) return err('Not your task', 403);
      if (stage === 'Reverted' && me.role !== 'sadmin') return err('Only the manager decides on a reverted installation', 403);
      const ns = NEXT[stage]?.[act]; if (!ns) return err('Action not allowed at this stage');
      if (stage === 'Survey' && (!NUM(d.sOut) || !NUM(d.sIn))) return err('Enter outside and inside fiber length (meters)');
      if (act === 'feasible' && !S('fSrc')) return err('Enter where the customer can be fed from');
      if (act === 'infeasible' && !S('fNote')) return err('Enter the reason it is not feasible');
      if (act === 'civil' && !S('cNote')) return err('Describe the civil work needed');
      if (stage === 'QC' && act === 'pass' && !(S('rx') !== '' && Number.isFinite(+d.rx))) return err('Enter the Rx power (dBm)');
      if (stage === 'QC' && act === 'fail' && !S('qcNote')) return err('Enter the reason for failing');
      const dn = STAGE_DEPT[ns], target = branches.find(b => b.name.toLowerCase() === dn.toLowerCase());
      if (!target) return err(`Department "${dn}" is not set up yet`, 409);
      const now = Date.now(), mineName = branches.find(b => b.id === me.branch)?.name || '';
      const nb = { ...rec, stage: ns, dept: target.id, team: '', assignee: '', status: ns === 'Completed' ? 'Completed' : ns === 'Closed' ? 'On Hold' : 'Forwarded', fwdAt: now, from: target.id !== me.branch ? mineName : (rec.from || ''), completed: ns === 'Completed' ? pkt() : '' };
      for (const k of ['sOut', 'sIn', 'fSrc', 'fNote', 'cNote']) if (k in d) nb[k] = S(k);
      if (stage === 'QC') { nb.qcNote = S('qcNote'); if (act === 'pass') { nb.rx = S('rx'); nb.qcStatus = 'Pass'; nb.qcBy = me.name || me.label; nb.qcDate = pkt(); } else nb.qcStatus = 'Fail'; }
      nb.hist = [...(rec.hist || []).slice(-40), { t: now, by: me.name || me.label, from: stage, to: ns, act, note: S('note') }];
      await st.setJSON('i:' + id, nb); return out({ ok: 1 });
    }

    // ---- main admin: branches (secondary admins) + global settings ----
    if (route === 'branch' && m === 'POST') {
      if (me.role !== 'admin') return err('Main admin only', 403);
      const name = ss(body.name, 60).trim(); if (!name) return err('Branch name required');
      const us = await get(st, 'users', {});
      let b = body.id ? branches.find(x => x.id === body.id) : null;
      if (body.id && !b) return err('Branch not found', 404);
      if (branches.some(x => x !== b && x.name.toLowerCase() === name.toLowerCase())) return err('Branch name already exists', 409);
      if (b) { b.name = name; if (ss(body.p)) { const e = setLogin(us, b.user, body.p, { branch: b.id }); if (e) return err(e); } }
      else { b = { id: rid(), name, user: ss(body.u, 30).trim().toLowerCase() }; const e = setLogin(us, b.user, body.p, { branch: b.id }); if (e) return err(e); branches.push(b); }
      await st.setJSON('users', us); await st.setJSON('branches', branches); return out({ ok: 1 });
    }
    if (route === 'branch' && m === 'DELETE') {
      if (me.role !== 'admin') return err('Main admin only', 403);
      const id = ss(url.searchParams.get('id'), 40), b = branches.find(x => x.id === id); if (!b) return err('Not found', 404);
      if (teams.some(t => t.branch === id)) return err('Is branch ki teams pehle delete karwayen', 409);
      const us = await get(st, 'users', {}); delete us[b.user];
      await st.setJSON('users', us); await st.setJSON('branches', branches.filter(x => x.id !== id)); return out({ ok: 1 });
    }
    if (route === 'cfg' && m === 'PUT') {
      if (me.role !== 'admin') return err('Main admin only', 403);
      await st.setJSON('cfg', { lt: Math.min(30, Math.max(1, parseInt(body.lt) || 3)), pw: Number.isFinite(+body.pw) ? +body.pw : -27, hol: ss(body.hol, 2000), bk: ss(body.bk, 10) });
      return out({ ok: 1 });
    }

    // ---- branch admin: teams (+ lead login) and role permissions ----
    if (route === 'perm' && m === 'PUT') {
      if (me.role !== 'sadmin') return err('Branch admin only', 403);
      const p = {}; for (const k of Object.keys(DEF)) if (body.perm && k in body.perm) p[k] = !!body.perm[k];
      br.perm = p; await st.setJSON('branches', branches); return out({ ok: 1 });
    }
    if (route === 'import' && m === 'POST') {
      if (me.role !== 'sadmin') return err('Manager only', 403);
      let P; try { P = planRows(Array.isArray(body.rows) ? body.rows.slice(0, 600) : []); } catch (e) { return err(e.message); }
      if (!P.length) return err('No rows found in the file');
      const us = await get(st, 'users', {}), bad = [];
      for (const t of P) {
        if (teams.some(x => x.name.toLowerCase() === t.name.toLowerCase())) bad.push('Team already exists: ' + t.name);
        for (const r of t.members) if (us[r.id] || r.id === adminName()) bad.push('Username already exists: ' + r.id);
      }
      if (bad.length) return err('Nothing imported. ' + bad.slice(0, 8).join('; ') + (bad.length > 8 ? ` (+${bad.length - 8} more)` : ''), 409);
      const people = P.reduce((n, t) => n + t.members.length, 0);
      if (body.dry) return out({ plan: P.map(t => ({ team: t.name, lead: t.lead.name, count: t.members.length })), teams: P.length, people });
      const creds = [];
      for (const t of P) {
        const T = { id: rid(), name: t.name, area: '', lead: t.lead.name, members: t.members.map(r => r.name), branch: me.branch }; teams.push(T);
        for (const r of t.members) {
          const pw = genPw(), e = setLogin(us, r.id, pw, { team: T.id, member: r.name }); if (e) return err(e);
          us[r.id].info = { id: r.id, des: r.des, veh: r.veh, grade: r.grade };
          creds.push([r.id, pw, r === t.lead ? 'Team Lead' : 'Member', t.name, r.name]);
        }
      }
      await st.setJSON('users', us); await st.setJSON('teams', teams); return out({ ok: 1, creds });
    }
    if (route === 'team' && m === 'POST') {
      if (me.role !== 'sadmin') return err('Branch admin only', 403);
      const name = ss(body.name, 60).trim(), lead = ss(body.lead, 80).trim(), area = ss(body.area, 120);
      if (!name || !lead) return err('Team name and lead name required');
      let t = body.id ? teams.find(x => x.id === body.id && x.branch === me.branch) : null;
      if (body.id && !t) return err('Team not found', 404);
      if (teams.some(x => x !== t && x.name.toLowerCase() === name.toLowerCase())) return err('Team name already exists', 409);
      const us = await get(st, 'users', {}), oldName = t?.name;
      if (!t) { if (!ss(body.u) || !ss(body.p)) return err('Lead username and password required'); t = { id: rid(), name, area, lead, members: [lead], branch: me.branch }; teams.push(t); }
      else { t.name = name; t.area = area; if (t.lead !== lead) { t.lead = lead; if (!t.members.includes(lead)) t.members.push(lead); } }
      if (ss(body.u)) { const e = setLogin(us, body.u, body.p, { team: t.id, member: lead }); if (e) return err(e); }
      if (oldName && oldName !== name) for (const r of (await allInst(st)).filter(r => r.team === oldName)) await st.setJSON('i:' + r.id, { ...r, team: name });
      await st.setJSON('users', us); await st.setJSON('teams', teams); return out({ ok: 1 });
    }
    if (route === 'team' && m === 'DELETE') {
      if (me.role !== 'sadmin') return err('Branch admin only', 403);
      const t = teams.find(x => x.id === ss(url.searchParams.get('id'), 40) && x.branch === me.branch); if (!t) return err('Not found', 404);
      if ((await allInst(st)).some(r => r.team === t.name)) return err('Is team ki installations hain: pehle delete/move karein', 409);
      const us = await get(st, 'users', {}); for (const k of Object.keys(us)) if (us[k].team === t.id) delete us[k];
      await st.setJSON('users', us); await st.setJSON('teams', teams.filter(x => x !== t)); return out({ ok: 1 });
    }

    // ---- team lead: members + their logins ----
    if (route === 'member' && (m === 'POST' || m === 'DELETE')) {
      if (me.role !== 'lead') return err('Team lead only', 403);
      const t = teams.find(x => x.id === me.teamId), us = await get(st, 'users', {});
      if (m === 'POST') {
        const name = ss(body.name, 80).trim(); if (!name || name === t.lead) return err('Invalid member name');
        const e = setLogin(us, body.u, body.p, { team: t.id, member: name }); if (e) return err(e);
        if (!t.members.includes(name)) t.members.push(name);
        await st.setJSON('users', us); await st.setJSON('teams', teams); return out({ ok: 1 });
      }
      const name = ss(url.searchParams.get('name'), 80); if (!name || name === t.lead || !t.members.includes(name)) return err('Invalid member');
      t.members = t.members.filter(x => x !== name);
      for (const k of Object.keys(us)) if (us[k].team === t.id && us[k].member === name) delete us[k];
      for (const r of (await allInst(st)).filter(r => r.team === t.name && r.assignee === name)) await st.setJSON('i:' + r.id, { ...r, assignee: '', status: r.status === 'Pending' ? 'Forwarded' : r.status });
      await st.setJSON('users', us); await st.setJSON('teams', teams); return out({ ok: 1 });
    }
    return err('Not found', 404);
  } catch (e) { console.error(e); return err('Server error', 500); }
};
