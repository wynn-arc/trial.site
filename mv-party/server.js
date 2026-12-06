const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));
app.get("/r/:code", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "index.html"))
);

// ---- room state (in memory; swap for Redis/Postgres if you need persistence) ----
const rooms = new Map();
const MAX_QUEUE = 30;

function getRoom(code) {
  if (!rooms.has(code)) rooms.set(code, { q: [], i: -1, t: 0, p: false, at: Date.now(), cleanup: null });
  return rooms.get(code);
}
const pos = (r) => (r.p ? r.t + (Date.now() - r.at) / 1000 : r.t);
const setPlayback = (r, t, p) => { r.t = t; r.p = p; r.at = Date.now(); };
const snapshot = (r) => ({ q: r.q, i: r.i, t: pos(r), p: r.p, v: r.q[r.i] ? r.q[r.i].vid : null });
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f]/g, "").slice(0, n);

function parseId(s) {
  s = String(s || "").trim();
  const m = s.match(/(?:youtu\.be\/|v=|embed\/|shorts\/|live\/)([\w-]{11})/) || s.match(/^([\w-]{11})$/);
  return m ? m[1] : null;
}

async function lookup(vid) {
  try {
    const res = await fetch(
      "https://www.youtube.com/oembed?format=json&url=" +
        encodeURIComponent("https://www.youtube.com/watch?v=" + vid),
      { signal: AbortSignal.timeout(4000) }
    );
    if (res.status === 404) return { error: "Video not found." };
    if (res.status === 401 || res.status === 403) return { error: "That video can't be embedded." };
    if (!res.ok) return { title: "Video " + vid };
    const j = await res.json();
    return { title: clean(j.title, 120) || "Video " + vid };
  } catch {
    return { title: "Video " + vid };
  }
}

io.on("connection", (socket) => {
  let code = null;
  let nick = "Guest";

  socket.on("join", (data) => {
    code = clean(data && data.code, 24).replace(/[^a-z0-9-]/gi, "");
    if (!code) return;
    nick = clean(data.nick, 20) || "Guest";
    socket.join(code);
    const r = getRoom(code);
    clearTimeout(r.cleanup);
    socket.emit("state", snapshot(r));
    io.to(code).emit("users", io.sockets.adapter.rooms.get(code).size);
  });

  const withRoom = (fn) => (data, ack) => {
    if (!code) return;
    fn(getRoom(code), data || {}, ack);
  };

  socket.on("add", withRoom(async (r, d) => {
    const vid = parseId(d.url);
    if (!vid) return socket.emit("notice", "That doesn't look like a YouTube link.");
    if (r.q.length >= MAX_QUEUE) return socket.emit("notice", "Queue is full.");
    const info = await lookup(vid);
    if (info.error) return socket.emit("notice", info.error);
    r.q.push({ id: Math.random().toString(36).slice(2, 10), vid, title: info.title, by: nick });
    if (r.i === -1) { r.i = 0; setPlayback(r, 0, true); }
    io.to(code).emit("state", snapshot(r));
  }));

  socket.on("remove", withRoom((r, d) => {
    const idx = r.q.findIndex((x) => x.id === d.id);
    if (idx === -1) return;
    const wasCurrent = idx === r.i;
    r.q.splice(idx, 1);
    if (idx < r.i) r.i--;
    else if (wasCurrent) {
      if (r.i >= r.q.length) r.i = r.q.length - 1;
      setPlayback(r, 0, r.i !== -1);
    }
    io.to(code).emit("state", snapshot(r));
  }));

  socket.on("play", withRoom((r, d) => {
    const idx = r.q.findIndex((x) => x.id === d.id);
    if (idx === -1) return;
    r.i = idx;
    setPlayback(r, 0, true);
    io.to(code).emit("state", snapshot(r));
  }));

  // a client reports a video ended (or failed to embed); advance once, even if many report it
  socket.on("ended", withRoom((r, d) => {
    if (!r.q[r.i] || r.q[r.i].vid !== d.vid) return;
    if (r.i + 1 < r.q.length) { r.i++; setPlayback(r, 0, true); }
    else setPlayback(r, 0, false);
    io.to(code).emit("state", snapshot(r));
  }));

  // play / pause / seek from anyone; relayed to everyone else
  socket.on("ctl", withRoom((r, d) => {
    if (!r.q[r.i] || r.q[r.i].vid !== d.v) return;
    setPlayback(r, Number(d.t) || 0, !!d.p);
    socket.to(code).emit("ctl", { t: r.t, p: r.p, v: d.v });
  }));

  // periodic position from whoever last controlled playback
  socket.on("beat", withRoom((r, d) => {
    if (!r.q[r.i] || r.q[r.i].vid !== d.v) return;
    setPlayback(r, Number(d.t) || 0, true);
    socket.to(code).emit("beat", { t: r.t, v: d.v });
  }));

  socket.on("chat", withRoom((r, d) => {
    const t = clean(d.t, 200).trim();
    if (t) socket.to(code).emit("chat", { n: nick, t });
  }));

  socket.on("react", withRoom((r, d) => {
    const e = ["🔥", "❤️", "😍", "👏", "🎉"].includes(d.e) ? d.e : "🎵";
    socket.to(code).emit("react", { e });
  }));

  socket.on("disconnect", () => {
    if (!code) return;
    const members = io.sockets.adapter.rooms.get(code);
    io.to(code).emit("users", members ? members.size : 0);
    if (!members) {
      const r = rooms.get(code);
      if (r) r.cleanup = setTimeout(() => rooms.delete(code), 10 * 60 * 1000);
    }
  });
});

server.listen(PORT, () => console.log("MV Party running on port " + PORT));
