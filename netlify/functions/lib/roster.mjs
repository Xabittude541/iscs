// Shared roster logic (used by the in-app Excel import and by seed/seed.mjs).
export const rank = d => { d = String(d || '').toLowerCase(); if (/driver/.test(d)) return 0; if (/technician/.test(d)) return 1; if (/associate/.test(d)) return 2; if (/assistant/.test(d)) return 3; if (/senior/.test(d)) return 6; if (/engineer(?!ing)/.test(d)) return 5; return 4; };
export const title = s => String(s || '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());
export const grp = g => { g = String(g || '').replace(/\s+/g, ' ').trim(); const m = g.match(/^bike team\s*(\d+)\s*(.*)$/i); return m ? `Bike team ${m[1]}${m[2] ? ' ' + m[2].trim() : ''}` : g; };
const YES = /^(y|yes|1|true|lead|x)$/i;

// rows: [{id,name,team,des,veh,grade,lead}] -> [{name, members:[{id,name,des,veh,grade}], lead}]
export function planRows(rows) {
  const ids = new Set(), groups = new Map();
  rows.forEach((x, n) => {
    const s = k => String(x?.[k] ?? '').trim();
    if (!s('id') && !s('name') && !s('team')) return;
    const r = { id: s('id').toLowerCase(), name: title(s('name')).slice(0, 80), team: grp(s('team')).slice(0, 60), des: s('des').replace(/Transmssion/gi, 'Transmission').slice(0, 80), veh: s('veh').slice(0, 40), grade: s('grade').toUpperCase().slice(0, 20), isLead: YES.test(s('lead')) };
    const who = `row ${n + 1} (${s('name') || s('id') || '?'})`;
    if (!/^[a-z0-9._-]{3,30}$/.test(r.id)) throw new Error(`Bad Employee ID in ${who}: use 3-30 letters/digits`);
    if (ids.has(r.id)) throw new Error('Duplicate Employee ID: ' + r.id);
    if (!r.name) throw new Error('Missing name in ' + who);
    if (!r.team) throw new Error('Missing team in ' + who);
    ids.add(r.id);
    if (!groups.has(r.team)) groups.set(r.team, []);
    if (groups.get(r.team).some(y => y.name.toLowerCase() === r.name.toLowerCase())) throw new Error(`Duplicate name "${r.name}" in team ${r.team}`);
    groups.get(r.team).push(r);
  });
  return [...groups].map(([name, m]) => ({ name, members: m, lead: m.find(x => x.isLead) || m.reduce((a, b) => rank(b.des) > rank(a.des) ? b : a) }));
}
