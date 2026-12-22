# Navigator MCP

Lets Claude read and update your Navigator data. Claude does the scoring and writing itself, so no paid AI service is called.

It runs on this Mac only and answers for the single admin account.

## Set up

Needs `NEON_DATABASE_URL` in the repo's `.env`, then:

```sh
claude mcp add -s user navigator -- "$PWD/node_modules/.bin/tsx" "$PWD/mcp/server.ts"
```

## Tools

| Tool | What it does |
|---|---|
| `get_profile` | Reads the resume, skills and letter preferences |
| `list_jobs`, `get_job` | Finds and reads saved jobs |
| `save_job`, `update_job` | Saves a posting (no duplicates) or changes its status and details |
| `prepare_scoring`, `save_score` | Gives Claude the scoring rules and evidence, then stores the score |
| `prepare_cover_letter`, `save_cover_letter` | Gives Claude the writing rules and evidence, then stores the letter |

There is no delete tool, and the resume is read-only.

The scoring and letter rules come from `src/prompts/` and `src/services/ai/jobContext.ts`, the same files the app uses.

## Tests

`npx vitest run --project mcp` runs against an in-memory database.
