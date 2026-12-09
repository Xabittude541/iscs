# ISCS – Installation Smart Control System (Netlify + Blobs)

Static frontend (`public/index.html`) + one Netlify Function (`netlify/functions/api.mjs`).
Data lives in **Netlify Blobs** (store `iscs`). Logins, roles and permissions are enforced **on the server**.

## Deploy
1. Push this folder to a GitHub repo.
2. Netlify → *Add new site → Import from Git* → pick the repo (build settings come from `netlify.toml`).
3. Site settings → *Environment variables*, add:
   - `SESSION_SECRET` – long random string (32+ chars)
   - `ADMIN_USER` – your admin username
   - `ADMIN_PASSWORD` – a strong admin password
4. Deploy, open the site, log in as the admin.

## First-time setup (as admin)
1. **Teams tab** → add each branch: name, area, lead, members (lead is added to members automatically).
2. **Teams tab → Logins & Access** → pick a member, set username + password (8+). Repeat per person.
3. Tick the **Role permissions** you want leads and members to have.
4. Forward work: **Installations → Add Installation** (task = Survey, team = branch). The lead then assigns it to a member in **Team Desk**.

## Roles
- **Admin** (env vars): everything – teams, logins, permissions, settings, delete.
- **Team Lead** (the team's lead): own team only – assign work, plus whatever permissions the admin enabled.
- **Member**: own tasks (and the team board if enabled); can start/complete own tasks.

## Notes
- Local dev: `npm i -g netlify-cli && npm i && netlify dev` (put the 3 variables in a `.env`).
- Renaming a member or deleting a team invalidates that person's login; re-create it.
- Sessions last 7 days. Everyone refreshes automatically every ~20 s; last write wins on the same record.
- No customer name/CNIC/phone should be stored; only installation IDs.
