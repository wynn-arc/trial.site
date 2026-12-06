# MV Party

Watch YouTube music videos in sync with friends. Node + Express + Socket.IO.

## Run locally
    npm install
    npm start
Open http://localhost:3000, then open the room link in a second browser window.

## Deploy (Render, easiest)
1. Push this folder to a GitHub repo.
2. On render.com: New > Web Service, pick the repo.
3. Build command: `npm install`   Start command: `npm start`
4. Once it's live, share the URL. Add a custom domain under Settings > Custom Domains.

Railway and Fly.io work the same way (they run `npm start` and provide the PORT variable).
Free tiers may sleep when idle, and rooms live in memory, so they reset on restart.
