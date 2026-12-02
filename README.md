# Runners Filadélfia

Ranking contínuo de corrida do grupo de atletas da IPB Filadélfia, alimentado pelo Strava.

- Front: `public/` (site) e `public/admin.html` (painel do administrador)
- API: `api/` (funções serverless da Vercel)
- Banco: Postgres (Neon). Script das tabelas em `db/migration.sql`

Variáveis de ambiente: `DATABASE_URL`, `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_VERIFY_TOKEN`, `ADMIN_PASSWORD`, `CRON_SECRET`, `SITE_URL`.
