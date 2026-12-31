# Navigator MCP

Lets Claude read and update your Navigator data. Claude does the scoring and writing itself, so no paid AI service is called.

Navigator holds two things that grow as you use it: a database of jobs, and a profile of who you are and what you want. Each job gets a match score (are you qualified?) and, once there is something to go on, an interest level (would you want it?).

It answers for the single admin account, and runs in two ways: on this Mac, or [online](#online-for-claude-on-the-web-and-phone) for Claude on the web and phone.

## Set up on this Mac

Needs `NEON_DATABASE_URL` in the repo's `.env`, then:

```sh
claude mcp add -s user navigator -- "$PWD/node_modules/.bin/tsx" "$PWD/mcp/server.ts"
```

## Online, for Claude on the web and phone

The same tools at `<your site>/api/mcp`, for any Claude account. Access depends on signing in to Navigator as the admin and pressing Allow, not on which Claude account asks. It is off until `MCP_PUBLIC_URL` is set.

1. Run `supabase/migrations/20261224000000_add_mcp_sign_in.sql` on the database **before** deploying this code. Exporting data and deleting accounts read its tables, so they fail without it.
2. In Vercel, set `MCP_PUBLIC_URL` to `https://<your site>/api/mcp`, for Production only, and deploy again. `NEON_DATABASE_URL` and `NEON_AUTH_BASE_URL` must be set too, which they already are for the app.
3. In Claude's settings, add a custom connector with that same address. Sign in to Navigator when it opens, then press Allow. If Claude asks for an OAuth client ID, enter `https://claude.ai/oauth/mcp-oauth-client-metadata` and leave the secret empty.

**Not available online:** `save_application_pdfs`, which needs Google Chrome and a folder on your computer.

**Cutting off access.** To disconnect every Claude account at once, run this on the database. It works right away:

```sql
UPDATE public.mcp_grants SET revoked_at = now() WHERE revoked_at IS NULL;
```

Do that first if you think someone else has access. Removing `MCP_PUBLIC_URL` and deploying again turns the whole thing off, but earlier Vercel deployments keep the settings they were built with. Changing your Navigator password doesn't disconnect Claude. An app can also end its own connection at `/oauth/revoke`.

**How it stays safe.** Only Claude can connect: its ID and return address are fixed in `api/_lib/mcpAuth.ts`, and nothing else can register. If Claude changes either, connecting stops working until that file is updated. An access token lasts 30 minutes. A refresh token lasts 30 days and works once; using an old one again disconnects that approval. The database holds only hashes of them. A connection not used for 30 days has to be approved again.

`npm run build` bundles the tools into `api/_mcp/online.js` for Vercel (see `scripts/build-mcp.mjs`), so a change to them is live online after the next deploy.

## Changes while a chat is open

This is for the server on this Mac. An open chat picks up changes by itself, usually within a few seconds: to anything in `mcp/`, `src/` or `api/_lib/`, to `.env`, and after an install. The registered `server.ts` only passes messages to the real server (`app.ts`) and starts a new one when those files change. Calls already running finish on the old one, and no call is ever run twice.

- If the new code doesn't start (a half-saved file, a syntax error, a missing import), the old server keeps serving and the reason goes to the server log. It's tried again at the next change.
- Types aren't checked, so code with only a type error is loaded.
- A change to `server.ts` or `reload.ts` still needs a reconnect (`/mcp`).

## Application statuses from Notion (optional)

One account can keep statuses and dates in a Notion database. Notion is then the source of truth for them, and they are never copied into Navigator's database. Set all three in the repo's `.env` for this server, and in the host's environment for the app:

| Variable | Value |
|---|---|
| `NOTION_TOKEN` | Token of a Notion integration that can read the database |
| `NOTION_APPLICATIONS_DATABASE_ID` | ID of that database |
| `NOTION_OWNER_USER_ID` | Navigator user ID of the account it belongs to |

The database needs these properties: `Name` (title), `Status` (status), `URL` (url), and the dates `Submitted`, `Interview` and `Decision`. A row is matched to a job by its posting link; if several rows have the same link, the last edited one counts.

`list_jobs`, `get_job` and the check for earlier applications then use the Notion status and give the date applied, and `update_job` won't change the status of a job that has a row. If Notion can't be reached, Navigator's own statuses are used and the result says so. Jobs with no row, and other accounts, work as before.

## Tools

| Tool | What it does |
|---|---|
| `get_profile` | Reads the career profile: resume, skills, university courses, what you want, and jobs you liked or passed on. A work, volunteer or project entry with something missing, such as its bullets, says so; that is worked out each time, never saved |
| `remember`, `forget` | Adds a fact about what you want, or removes a fact, story or form answer. Facts and stories also show in Settings, under Application preferences |
| `start_interview` | Gives Claude the questions to ask and what it already knows, so you can just talk. For a scored job, it starts with the requirements that have no proof or only partial proof. Then it asks about unfinished resume entries, including hidden ones. Also a command: `/mcp__navigator__interview` |
| `save_stories` | Adds or corrects stories about things you did, used as evidence in letters and interviews. Each can hold what came of it, the skills it proves and the resume entry or course it comes from. With a scored job, a story is added to the proof for the requirements it shows and closes their questions, except must-haves; the score stays the same |
| `save_skills` | Adds, corrects, renames or removes skills, with their level and the evidence for them. Several changes are saved together or not at all |
| `save_resume_entries` | Adds resume entries or changes existing ones, including exact start and end dates for forms, which are never printed |
| `save_courses` | Saves your university courses by term, or updates them when sent again. Courses still in progress and withdrawn ones are kept apart from completed ones, and a GPA is only stored if your school's document shows it |
| `get_form_answers`, `save_form_answers` | Reads or saves your answers to standard application-form questions. They stay out of `get_profile`; Claude sees one in `prepare_application` or a job's resume or letter instructions only when it answers that job's question |
| `save_writing_preferences` | Sets how you want your cover letters written, the same box as in Settings |
| `save_contact_details` | Sets the phone, email or website at the top of the resume |
| `list_contact_messages` | Reads messages sent through the contact form |
| `react_to_job` | Records that you like or are passing on a job, and why |
| `list_jobs`, `get_job` | Finds and reads saved jobs, with your earlier applications to the same employer |
| `save_job`, `update_job` | Saves a posting (no duplicates) or changes its status and details |
| `prepare_scoring`, `save_score` | Gives Claude the scoring rules and evidence, then stores the score, the proof that answers each requirement (a story, resume entry, skill or course) with how strong it is, and the job's gaps: must-haves and required things your evidence doesn't show. Claude asks about them right away, and saved form answers or proof settle the ones they cover; a must-have always needs an answer |
| `prepare_application` | Says where one application stands: reasons to stop (already applied, passed on, AI ban), deadline, what is done and left, every open question at once, your answers about its must-haves and required things (so one that doesn't clearly meet them gets raised) and the next step. It changes nothing |
| `prepare_resume`, `save_tailored_resume` | Gives Claude the job and your evidence, led by the proof matched to each requirement, then stores a version of your resume for that job. Your main resume stays as it is |
| `prepare_cover_letter`, `save_cover_letter` | Gives Claude the writing rules and evidence, led by the same matched proof, then stores the letter |
| `save_application_pdfs` | Saves a job's tailored resume and cover letter as PDF files in a folder you choose, the same as the app's Download button. For an employer that wants one document, `combined` puts the letter and then the resume in one file, which you can name. Needs Google Chrome |

There is no tool to delete a job, a course or a resume entry. An entry can be hidden instead, and a course can be deleted on the app's Transcript page.

If Navigator is open in a tab, refresh it to see changes made here.

The scoring and letter rules come from `src/prompts/` and `src/services/ai/jobContext.ts`, the same files the app uses.

## Tests

`npx vitest run mcp` (which includes the online server's `tests/api/mcp.test.ts`) runs against an in-memory database. One test starts Google Chrome in the background to print a made-up resume and letter; it is skipped when Chrome isn't installed.
