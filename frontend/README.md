# Referral Intake Frontend

Start the Docker backend using the [repository setup](../README.md#run-the-app).
From this directory, run `npm ci` and then `npm run dev`. Open
http://localhost:3000. Next.js proxies referral file requests to the Docker API
at http://127.0.0.1:8123.

```bash
npm run lint
npx tsc --noEmit
```
