// ISCS API: auth + role enforcement + storage in Netlify Blobs.
import { getStore } from '@netlify/blobs';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const config = { path: '/api/*' };

const ENV = k => process.env[k] || '';
const out = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...h } });
const err = (m, s = 400) => out({ error: m }, s);
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && timingSafeEqual(a, b); };
const sig = p => createHmac('sha256', ENV('SESSION_SECRET')).update(p).digest('base64url');
const hash = (p, salt) => scryptSync(p, salt, 32).toString('hex');
const ss = (x, n = 300) => String(x ?? '').slice(0, n);
const get = async (st, k, d) => (await st.get(k, { type: 'json' })) ?? d;
const adminName = () => ENV('ADMIN_USER').toLowerCase();

const DEF = { lQC: 1, lFT: 1, lEdit: 1, mQC: 0, mBoard: 1 };
const P = (c, k) => { const p = c.perm || {}; return k in p ? !!p[k] : !!DEF[k]; };
const QCK = ['bpr', 'cable', 'dev', 'dc', 'rx', 'qcBy', 'qcDate', 'qcNote', 'qcStatus'];
const FTK = ['nap', 'fiber', 'dj'];
const WK = ['status', 'completed', 'assignee'];
const ALLK = ['id', 'ticket', 'team', 'area', 'received', 'completed', 'status', 'priority', 'task', 'assignee', 'fwd', 'notes', ...FTK, ...QCK];

const sess = req => {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)iscs=([^;]+)/);
  if (!m) return null;
  const [p, g] = m[1].split('.');
  if (!p || !g || !eq(sig(p), g)) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
};

// Role is resolved from stored data on every request, so admin changes apply immediately.
async function who(st, req) {
  const s = sess(req); if (!s) return null;
  if (s.a) return adminName() && s.u === adminName() ? { u: s.u, role: 'admin', name: 'Admin' } : null;
  const x = (await get(st, 'users', {}))[s.u]; if (!x) return null;
  const t = (await get(st, 'teams', [])).find(t => t.id === x.team);
  if (!t || !t.members.includes(x.member)) return null;
  return { u: s.u, role: t.lead === x.member ? 'lead' : 'member', team: t.name, teamId: t.id, name: x.member };
}

async function allInst(st) {
  const { blobs } = await st.list({ prefix: 'i:' }); const res = [];
  for (let i = 0; i < blobs.length; i += 40)
    res.push(...await Promise.all(blobs.slice(i, i + 40).map(b => st.get(b.key, { type: 'json' }))));
  return res.filter(Boolean);
}

async function upsert(st, me, cfg, teams, b) {
  const id = ss(b?.id, 60);
  if (!id || /[\/\s]/.test(id)) return [400, 'Bad id'];
  const old = await st.get('i:' + id, { type: 'json' });
  let keys = null;
  if (me.role === 'lead') {
    if ((old ? old.team : b.team) !== me.team && old) return [403, 'Other team'];
    if (!old && !P(cfg, 'lEdit')) return [403, 'Not allowed to add'];
    keys = [...(P(cfg, 'lEdit') ? ['ticket', 'area', 'received', 'priority', 'task', 'notes', 'fwd'] : []), ...WK, ...(P(cfg, 'lQC') ? QCK : []), ...(P(cfg, 'lFT') ? FTK : [])];
    if (!old) keys.push('team');
  } else if (me.role === 'member') {
    if (!old || old.assignee !== me.name || old.team !== me.team) return [403, 'Not your task'];
    keys = ['status', 'completed', ...(P(cfg, 'mQC') ? QCK : [])];
  }
  const nb = { ...(old || {}) };
  for (const k of ALLK) if (k in b && (!keys || keys.includes(k) || k === 'id')) nb[k] = ss(b[k]);
  nb.id = id;
  if (me.role === 'lead' && !old) nb.team = me.team;
  if (!nb.ticket || !nb.team || !nb.received) return [400, 'ticket, team, received required'];
  if (me.role !== 'admin' && nb.assignee) {
    const t = teams.find(t => t.name === nb.team);
    if (!t || !t.members.includes(nb.assignee)) return [400, 'Assignee not in team'];
  }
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
  }
  try {
    if (route === 'login' && m === 'POST') {
      const u = ss(body?.u, 60).trim().toLowerCase(), p = ss(body?.p, 200);
      let tok = null;
      if (ENV('ADMIN_USER') && ENV('ADMIN_PASSWORD') && eq(u, adminName()) && eq(p, ENV('ADMIN_PASSWORD'))) tok = { u, a: 1 };
      else { const x = (await get(st, 'users', {}))[u]; if (x && eq(hash(p, x.salt), x.hash)) tok = { u }; }
      if (!tok) { await new Promise(r => setTimeout(r, 600)); return err('Wrong username or password', 401); }
      const pl = Buffer.from(JSON.stringify({ ...tok, exp: Date.now() + 7 * 864e5 })).toString('base64url');
      return out({ ok: 1 }, 200, { 'set-cookie': `iscs=${pl}.${sig(pl)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${7 * 86400}` });
    }
    if (route === 'logout' && m === 'POST') return out({ ok: 1 }, 200, { 'set-cookie': 'iscs=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });

    const me = await who(st, req); if (!me) return err('login', 401);
    const adm = me.role === 'admin';
    const teams = await get(st, 'teams', []), cfg = await get(st, 'cfg', {});

    if (route === 'state' && m === 'GET') {
      let inst = await allInst(st), users = [];
      if (!adm) {
        inst = inst.filter(r => r.team === me.team && (me.role === 'lead' || P(cfg, 'mBoard') || r.assignee === me.name));
      } else users = Object.entries(await get(st, 'users', {})).map(([u, x]) => ({ u, team: x.team, member: x.member }));
      return out({ me: { u: me.u, role: me.role, team: me.team || '', name: me.name }, teams: adm ? teams : teams.filter(t => t.id === me.teamId), cfg, installs: inst, users });
    }
    if (route === 'install' && m === 'PUT') { const [s, d] = await upsert(st, me, cfg, teams, body || {}); return s === 200 ? out(d) : err(d, s); }
    if (route === 'install' && m === 'DELETE') {
      if (!adm) return err('Admin only', 403);
      const id = ss(url.searchParams.get('id'), 60); if (!id) return err('id');
      await st.delete('i:' + id); return out({ ok: 1 });
    }
    if (!adm) return err('Admin only', 403);

    if (route === 'teams' && m === 'PUT') {
      if (!Array.isArray(body)) return err('Array expected');
      const t = body.map(t => ({ id: ss(t.id, 40), name: ss(t.name, 60), area: ss(t.area, 120), lead: ss(t.lead, 80), members: (Array.isArray(t.members) ? t.members : []).map(x => ss(x, 80)).filter(Boolean).slice(0, 100) })).filter(t => t.id && t.name);
      await st.setJSON('teams', t); return out({ ok: 1 });
    }
    if (route === 'cfg' && m === 'PUT') {
      const n = Math.min(30, Math.max(1, parseInt(body.lt) || 3)), pw = Number.isFinite(+body.pw) ? +body.pw : -27, perm = {};
      for (const k of Object.keys(DEF)) if (body.perm && k in body.perm) perm[k] = !!body.perm[k];
      await st.setJSON('cfg', { lt: n, pw, hol: ss(body.hol, 2000), perm, bk: ss(body.bk, 10) }); return out({ ok: 1 });
    }
    if (route === 'user' && m === 'POST') {
      const u = ss(body.u, 30).toLowerCase(), p = ss(body.p, 200);
      if (!/^[a-z0-9._-]{3,30}$/.test(u) || u === adminName()) return err('Invalid username');
      const t = teams.find(t => t.id === body.team); if (!t || !t.members.includes(body.member)) return err('Team/member not found');
      const us = await get(st, 'users', {});
      if (us[u] && (us[u].team !== t.id || us[u].member !== body.member)) return err('Username already used by someone else', 409);
      for (const k of Object.keys(us)) if (us[k].team === t.id && us[k].member === body.member && k !== u) delete us[k];
      if (p) { if (p.length < 8) return err('Password must be 8+ characters'); const salt = randomBytes(16).toString('hex'); us[u] = { salt, hash: hash(p, salt), team: t.id, member: body.member }; }
      else if (us[u]) us[u] = { ...us[u], team: t.id, member: body.member };
      else return err('Password required for a new login');
      await st.setJSON('users', us); return out({ ok: 1 });
    }
    if (route === 'user' && m === 'DELETE') {
      const us = await get(st, 'users', {}); delete us[ss(url.searchParams.get('u'), 30).toLowerCase()];
      await st.setJSON('users', us); return out({ ok: 1 });
    }
    return err('Not found', 404);
  } catch (e) { console.error(e); return err('Server error', 500); }
};
