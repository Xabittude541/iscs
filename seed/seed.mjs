// One-time loader: creates the 5 departments (Installation, Hanging/pulling, Civil, QC, Planning) each with a manager login,
// then loads the roster as one team per group into ROSTER_DEPT (default Installation),
// a lead per team (highest designation), and a login for every person (username = employee ID).
// Usage:  NETLIFY_SITE_ID=... NETLIFY_AUTH_TOKEN=... node seed/seed.mjs [--dry]
import { getStore } from '@netlify/blobs';
import { randomBytes, scryptSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rank = d => { d = d.toLowerCase(); if (/driver/.test(d)) return 0; if (/technician/.test(d)) return 1; if (/associate/.test(d)) return 2; if (/assistant/.test(d)) return 3; if (/senior/.test(d)) return 6; if (/engineer(?!ing)/.test(d)) return 5; return 4; };
const title = s => s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());
const grp = g => { g = g.trim(); const m = g.match(/^bike team\s*(\d+)\s*(.*)$/i); return m ? `Bike team ${m[1]}${m[2] ? ' ' + m[2].trim() : ''}` : g; };
const rid = () => randomBytes(6).toString('hex');
const AL = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const pw = () => Array.from(randomBytes(10), b => AL[b % AL.length]).join('');
const mk = p => { const salt = randomBytes(16).toString('hex'); return { salt, hash: scryptSync(p, salt, 32).toString('hex') }; };

export function plan(text) {
  const rows = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => {
    const [id, name, des, veh, g, grade] = l.split('|').map(x => x.trim());
    return { id, name: title(name), des: des.replace(/Transmssion/gi, 'Transmission'), veh, grp: grp(g), grade: grade.toUpperCase() };
  });
  const ids = new Set(); const groups = new Map();
  for (const r of rows) {
    if (!/^[a-z0-9._-]{3,30}$/i.test(r.id) || ids.has(r.id)) throw new Error('Bad/duplicate employee id: ' + r.id);
    ids.add(r.id);
    if (!groups.has(r.grp)) groups.set(r.grp, []);
    if (groups.get(r.grp).some(x => x.name === r.name)) throw new Error('Duplicate name in ' + r.grp + ': ' + r.name);
    groups.get(r.grp).push(r);
  }
  return [...groups].map(([name, m]) => ({ name, members: m, lead: m.reduce((a, b) => rank(b.des) > rank(a.des) ? b : a) }));
}

export const DEPTS = ['Installation', 'Hanging/pulling', 'Civil', 'QC', 'Planning'];
const slug = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.manager';

export async function seed(st, { text, rosterDept = 'Installation', dry = false }) {
  const get = async (k, d) => (await st.get(k, { type: 'json' })) ?? d;
  const users = await get('users', {}), branches = await get('branches', []), teams = await get('teams', []);
  const P = plan(text), bad = [];
  if (!DEPTS.includes(rosterDept)) bad.push('unknown department: ' + rosterDept);
  for (const d of DEPTS) { if (branches.some(b => b.name.toLowerCase() === d.toLowerCase())) bad.push('department exists: ' + d); if (users[slug(d)]) bad.push('username exists: ' + slug(d)); }
  for (const t of P) { if (teams.some(x => x.name.toLowerCase() === t.name.toLowerCase())) bad.push('team exists: ' + t.name); for (const m of t.members) if (users[m.id]) bad.push('username exists: ' + m.id); }
  if (bad.length) throw new Error('Nothing written. Conflicts:\n  ' + bad.join('\n  '));
  if (dry) return { plan: P, creds: [] };
  const creds = [], B = {};
  for (const d of DEPTS) { const b = { id: rid(), name: d, user: slug(d) }, p = pw(); B[d] = b; branches.push(b); users[b.user] = { ...mk(p), branch: b.id }; creds.push([b.user, p, 'Manager', d, '']); }
  const b = B[rosterDept];
  for (const t of P) {
    const T = { id: rid(), name: t.name, area: '', lead: t.lead.name, members: t.members.map(m => m.name), branch: b.id }; teams.push(T);
    for (const m of t.members) {
      const p = pw(); users[m.id] = { ...mk(p), team: T.id, member: m.name, info: { id: m.id, des: m.des, veh: m.veh, grade: m.grade } };
      creds.push([m.id, p, m === t.lead ? 'Team Lead' : 'Member', t.name, m.name]);
    }
  }
  await st.setJSON('users', users); await st.setJSON('teams', teams); await st.setJSON('branches', branches);
  return { plan: P, creds };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry'), e = k => process.env[k];
  if (!e('NETLIFY_SITE_ID') || !e('NETLIFY_AUTH_TOKEN')) { console.error('Set NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN (a Netlify personal access token).'); process.exit(1); }
  const st = getStore({ name: 'iscs', siteID: e('NETLIFY_SITE_ID'), token: e('NETLIFY_AUTH_TOKEN'), consistency: 'strong' });
  const text = readFileSync(fileURLToPath(new URL('./roster.txt', import.meta.url)), 'utf8');
  try {
    const r = await seed(st, { text, rosterDept: e('ROSTER_DEPT') || 'Installation', dry });
    for (const t of r.plan) console.log(`${t.name.padEnd(16)} lead: ${t.lead.name} (${t.lead.des})  members: ${t.members.length}`);
    console.log(`\n${r.plan.length} teams, ${r.plan.reduce((n, t) => n + t.members.length, 0)} people` + (dry ? '  [DRY RUN - nothing written]' : ''));
    if (!dry) {
      const q = s => '"' + String(s).replace(/"/g, '""') + '"';
      writeFileSync('credentials.csv', 'username,password,role,team,name\n' + r.creds.map(c => c.map(q).join(',')).join('\n') + '\n');
      console.log('Written to Netlify Blobs. Logins saved in ./credentials.csv  (give each person theirs, then delete the file).');
    }
  } catch (x) { console.error(x.message); process.exit(1); }
}
