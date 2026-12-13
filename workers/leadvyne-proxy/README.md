# leadvyne-proxy

Serves the Leadvyne CRM (`https://app.leadvyne.com`) at `https://leadvyne.zamrabooking.com`.
`/` maps to `/flight-crm.html`. Change `ORIGIN` / `HOME_PAGE` at the top of `src/index.js`.

Deploy: `cd workers/leadvyne-proxy && npx wrangler deploy`
