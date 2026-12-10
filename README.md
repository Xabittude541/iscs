# ISCS – Installation Smart Control System (Netlify + Blobs)

Static frontend (`public/index.html`) + one Netlify Function (`netlify/functions/api.mjs`).
Data lives in **Netlify Blobs** (store `iscs`). Logins and every permission are enforced **on the server**.

## Hierarchy
```
Main Admin (env vars, view-only)
 ├─ Branch Admin 1 (= one branch)        ├─ Branch Admin 2
 │   └─ Team ─ Team Lead                 │   └─ Team ─ Team Lead
 │        └─ Members (logins)            │        └─ Members (logins)
```
| Role | Creates | Can see / do |
|---|---|---|
| **Main Admin** | Branches (each with a Branch Admin login) | View all branches, their teams and installations. Cannot edit installations. Sets global settings. |
| **Branch Admin** | Teams in own branch + each team's Lead login | Own branch only: forwards installation IDs to teams, edits/deletes them, QC, FTTH, dashboard, role permissions. |
| **Team Lead** | Members + their logins | Own team only: assigns forwarded work to members, plus what the Branch Admin allowed. |
| **Member** | – | Own tasks (Start / Done / Hold); team board if allowed. |

## Deploy
1. Push this folder to GitHub → Netlify *Add new site → Import from Git* (settings come from `netlify.toml`).
2. Site settings → Environment variables: `SESSION_SECRET` (32+ random chars), `ADMIN_USER`, `ADMIN_PASSWORD`.
3. Deploy and log in as the Main Admin.

## Setup flow
1. **Main Admin → Branches**: create a branch + Branch Admin username/password.
2. **Branch Admin → Teams**: create a team, name its Lead, give the Lead a username/password. Set role permissions.
3. **Team Lead → My Team**: add members and set their usernames/passwords.
4. **Branch Admin → Installations**: add an installation ID (task = Survey) for a team → **Team Lead → Team Desk** assigns it to a member → the member works it.

## Notes
- Team names are unique across the whole system. Deleting a team needs its installations moved/deleted first; deleting a branch needs its teams deleted first.
- Users can change their own password; the Main Admin password is changed in Netlify env vars.
- Local dev: `npm i -g netlify-cli && npm i && netlify dev` (put the 3 variables in `.env`).
- Sessions last 7 days; screens refresh about every 20 s; last write wins on the same record.
- Do not store customer names/CNIC/phones, only installation IDs.

## Your organisation in the system
```
Faisalabad Main  = Main Admin (env vars, view-only)
 ├─ Installation      → Manager (= Branch Admin) → Teams → Team Lead → Members
 ├─ Hanging/pulling   → Manager → Teams → Team Lead → Members
 ├─ Civil             → Manager → Teams → Team Lead → Members
 ├─ QC                → Manager → Teams → Team Lead → Members
 └─ Planning          → Manager → Teams → Team Lead → Members
```
In the app a department is a "branch" internally, and a Manager is a Branch Admin. Each Manager sees only their own department's teams.

## Loading the staff roster (one time)
`seed/roster.txt` holds the 57 staff in 25 groups. The loader creates the 5 departments with a manager login each
(`installation.manager`, `hanging-pulling.manager`, `civil.manager`, `qc.manager`, `planning.manager`), then loads one team per roster group into the
department named in `ROSTER_DEPT` (default `Installation`), with the lead (highest designation; ties go to the first listed) and a login
for every person (username = employee ID, random password).
1. Create a Netlify personal access token (User settings → Applications) and note your Site ID (Site configuration).
2. `npm install`
3. Preview: `NETLIFY_SITE_ID=... NETLIFY_AUTH_TOKEN=... npm run seed:dry`
4. Load: `NETLIFY_SITE_ID=... NETLIFY_AUTH_TOKEN=... ROSTER_DEPT="Installation" npm run seed`
5. Hand out the passwords from `credentials.csv`, then delete it. It refuses to run if any department, team or username already exists.
The roster holds names, IDs and vehicle numbers: keep the GitHub repo **private** (`seed/roster.txt` is git-ignored by default).
To change a lead later: Manager → Teams → edit the team.

## Workflow between departments
```
Installation (survey) → Planning (feasibility) → Hanging/pulling [→ Civil → back] → Installation (ONT) → QC → Completed
                              └─ not feasible → back to the Installation manager (re-survey or close)
                                                                  QC fail → back to Installation (ONT)
```
- Only the **Installation manager** adds new installations. Each department's manager sends an arriving item to one of their teams, the team lead assigns a member, and the member presses the stage action (Survey: send with outside/inside fiber meters; Planning: feasible/not feasible with reason; Pulling: done or needs civil; Civil: done; ONT: done; QC: pass with Rx power or fail with reason).
- **Hand-off hides it from the sender.** Once forwarded, the installation disappears from the sending department and appears only in the receiving department (the main admin still sees everything). The receiving department sees where it came from.
- **Notifications:** when an installation arrives in your inbox (manager: new item for the department; lead: sent to your team; member: assigned to you) the app plays a chime, shows a toast, and shows a system notification if allowed. The app checks for new items every 10 s, including when the tab is in the background. Allow notifications when the browser asks at login.
- Limit: alerts only work while the app is open (or in a background tab/installed app). A phone that has fully closed the app will not be alerted; that needs server push (Web Push), which is not included.
- Every department (Installation, Planning, Hanging/pulling, Civil, QC) needs a manager, at least one team and a lead before items can be forwarded to it. The seed creates the managers; each manager creates their own teams.

## Easiest way to load staff: upload an Excel file
Log in as a department **Manager** → **Teams** tab → **Import staff from Excel**.
- Columns (first row = headings): **Employee ID, Name, Team** (required); Designation, Vehicle, Grade, Lead (optional, write `Yes` for the lead).
- Each different Team value becomes a team. The lead is the row marked `Yes`; if none is marked, the highest designation.
- You see a preview first. After you confirm, every person gets a login (username = Employee ID, random password) and `credentials.csv` downloads once. Keep it safe and delete it after handing out the passwords.
- Nothing is written if anything conflicts (team or username already exists, duplicate ID, missing name/team).
- `public/roster-template.xlsx` is a blank template. CSV files also work. The command-line loader in `seed/` is only needed to create the 5 departments and manager logins.
