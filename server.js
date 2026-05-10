const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  advanceRoomClock,
  applyAction,
  createRoom,
  getClientState,
  joinRoom,
  kickOfflinePlayer,
  leaveSeat,
  normalizeRoom,
  pauseRoom,
  restartGame,
  resumeRoom,
  seatPlayer,
  sendChatMessage,
  setConnected,
  setNextHandMode,
  setPlayerStack,
  startHand,
  transferHost,
  updateConfig
} = require("./src/game");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");

let room = loadRoom();
const clients = new Map();

function loadRoom() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return normalizeRoom(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")), { resetConnections: true });
    }
  } catch (error) {
    console.warn("Failed to load state, starting a new room:", error.message);
  }
  return createRoom();
}

function saveRoom() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  room.updatedAt = new Date().toISOString();
  fs.writeFileSync(STATE_FILE, JSON.stringify(room, null, 2));
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("请求体过大"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("请求 JSON 格式不正确"));
      }
    });
    req.on("error", reject);
  });
}

function mutate(fn) {
  const result = fn();
  saveRoom();
  broadcastState();
  return result;
}

function tokenFromReq(req, url) {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) {
    return header.slice("Bearer ".length);
  }
  return url.searchParams.get("token") || "";
}

async function handleApi(req, res, url) {
  try {
    if (req.method === "GET" && url.pathname === "/api/state") {
      return sendJson(res, 200, { state: getClientState(room, tokenFromReq(req, url)) });
    }

    if (req.method !== "POST") {
      return sendJson(res, 405, { error: "方法不支持" });
    }

    const body = await readBody(req);
    const token = body.token || tokenFromReq(req, url);

    if (url.pathname === "/api/join") {
      const player = mutate(() => joinRoom(room, body.nickname, body.token));
      return sendJson(res, 200, {
        token: player.token,
        playerId: player.id,
        state: getClientState(room, player.token)
      });
    }

    if (url.pathname === "/api/config") {
      mutate(() => updateConfig(room, token, body.config || {}));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/seat") {
      mutate(() => seatPlayer(room, token, body.seat));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/leave-seat") {
      mutate(() => leaveSeat(room, token));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/start-hand") {
      mutate(() => startHand(room, token));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/pause") {
      mutate(() => pauseRoom(room, token));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/resume") {
      mutate(() => resumeRoom(room, token));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/next-hand-mode") {
      mutate(() => setNextHandMode(room, token, body.mode));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/restart-game") {
      mutate(() => restartGame(room, token));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/kick") {
      mutate(() => kickOfflinePlayer(room, token, body.playerId));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/transfer-host") {
      mutate(() => transferHost(room, token, body.playerId));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/action") {
      mutate(() => applyAction(room, token, body.action, body.amount));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/chat") {
      mutate(() => sendChatMessage(room, token, body.message));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    if (url.pathname === "/api/set-stack") {
      mutate(() => setPlayerStack(room, token, body.playerId, body.stack));
      return sendJson(res, 200, { state: getClientState(room, token) });
    }

    return sendJson(res, 404, { error: "接口不存在" });
  } catch (error) {
    return sendJson(res, 400, { error: error.message || "请求失败" });
  }
}

function handleEvents(req, res, url) {
  const token = tokenFromReq(req, url);
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no"
  });
  res.write(": connected\n\n");

  if (!clients.has(token)) {
    clients.set(token, new Set());
  }
  clients.get(token).add(res);
  setConnected(room, token, true);
  sendState(res, token);
  broadcastState();

  req.on("close", () => {
    const set = clients.get(token);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        clients.delete(token);
        setConnected(room, token, false);
        broadcastState();
      }
    }
  });
}

function sendState(res, token) {
  res.write(`event: state\n`);
  res.write(`data: ${JSON.stringify(getClientState(room, token))}\n\n`);
}

function broadcastState() {
  for (const [token, set] of clients.entries()) {
    for (const res of set) {
      sendState(res, token);
    }
  }
}

setInterval(() => {
  for (const set of clients.values()) {
    for (const res of set) {
      res.write(": ping\n\n");
    }
  }
}, 25000).unref();

setInterval(() => {
  try {
    if (advanceRoomClock(room)) {
      saveRoom();
      broadcastState();
    }
  } catch (error) {
    console.error("Failed to advance room clock:", error);
  }
}, 250).unref();

function serveStatic(req, res, url) {
  const requestPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const decoded = decodeURIComponent(requestPath);
  const filePath = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    res.writeHead(200, { "content-type": contentType(filePath) });
    res.end(data);
  });
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".svg") return "image/svg+xml";
  return "application/octet-stream";
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    handleApi(req, res, url);
    return;
  }
  if (url.pathname === "/events") {
    handleEvents(req, res, url);
    return;
  }
  serveStatic(req, res, url);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LAN Texas Hold'em is running on port ${PORT}`);
  for (const address of localAddresses()) {
    console.log(`Open http://${address}:${PORT}`);
  }
});

function localAddresses() {
  const addresses = ["127.0.0.1"];
  for (const items of Object.values(os.networkInterfaces())) {
    for (const item of items || []) {
      if (item.family === "IPv4" && !item.internal) {
        addresses.push(item.address);
      }
    }
  }
  return [...new Set(addresses)];
}
