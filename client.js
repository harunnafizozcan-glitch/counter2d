const $ = (id) => document.getElementById(id);

const canvas = $("game");
const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });

const connPill = $("connPill");
const roomIdEl = $("roomId");
const scoreboard = $("scoreboard");
const overlay = $("overlay");
const overlayTitle = $("overlayTitle");
const overlayText = $("overlayText");
const restartBtn = $("restartBtn");

const state = {
  ws: null,
  connected: false,
  roomId: null,
  playerId: null,
  started: false,
  map: null,
  players: [],
  coins: [],
  input: { dx: 0, dy: 0 },
  lastSentAt: 0
};

function setConn(ok, text) {
  connPill.textContent = text;
  connPill.style.borderColor = ok ? "rgba(34,197,94,.45)" : "rgba(239,68,68,.45)";
  connPill.style.background = ok ? "rgba(34,197,94,.12)" : "rgba(239,68,68,.10)";
  connPill.style.color = ok ? "#bbf7d0" : "#fecaca";
}

function showOverlay(title, text) {
  overlay.style.display = "flex";
  overlayTitle.textContent = title;
  overlayText.textContent = text;
}

function hideOverlay() {
  overlay.style.display = "none";
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}`);
  state.ws = ws;

  setConn(false, "Bağlanıyor…");
  showOverlay("Bağlanıyor", "Sunucuya bağlanılıyor…");

  ws.addEventListener("open", () => {
    state.connected = true;
    setConn(true, "Bağlandı");
    ws.send(JSON.stringify({ t: "join" }));
  });

  ws.addEventListener("close", () => {
    state.connected = false;
    state.started = false;
    setConn(false, "Bağlantı koptu");
    showOverlay("Bağlantı koptu", "Yeniden bağlanılıyor…");
    setTimeout(connect, 800);
  });

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.t === "joined") {
      state.roomId = msg.roomId;
      state.playerId = msg.playerId;
      state.started = Boolean(msg.started);
      state.map = msg.map;
      state.players = msg.players ?? [];
      state.coins = msg.map?.coins ?? [];
      roomIdEl.textContent = state.roomId?.slice(0, 6) ?? "-";
      renderScoreboard();
      if (!state.started) {
        showOverlay("Eşleşme bekleniyor", "En az 2 oyuncu gelince maç başlayacak.");
      }
      return;
    }

    if (msg.t === "players") {
      if (msg.roomId !== state.roomId) return;
      state.players = msg.players ?? [];
      renderScoreboard();
      if (!state.started) {
        showOverlay("Eşleşme bekleniyor", "En az 2 oyuncu gelince maç başlayacak.");
      }
      return;
    }

    if (msg.t === "start") {
      if (msg.roomId !== state.roomId) return;
      state.started = true;
      state.map = msg.map;
      state.players = msg.players ?? [];
      state.coins = msg.map?.coins ?? [];
      renderScoreboard();
      hideOverlay();
      return;
    }

    if (msg.t === "state") {
      if (msg.roomId !== state.roomId) return;
      state.players = msg.players ?? state.players;
      state.coins = msg.coins ?? state.coins;
      renderScoreboard();
      return;
    }
  });
}

function renderScoreboard() {
  const ps = [...(state.players ?? [])].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  scoreboard.innerHTML = "";
  for (const p of ps) {
    const row = document.createElement("div");
    row.className = "scoreRow";
    const left = document.createElement("div");
    left.className = "scoreLeft";
    const dot = document.createElement("div");
    dot.className = "dot";
    dot.style.background = p.color || "#93c5fd";
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = p.id === state.playerId ? `${p.name} (sen)` : p.name;
    left.append(dot, who);

    const pts = document.createElement("div");
    pts.className = "pts";
    pts.textContent = String(p.score ?? 0);
    row.append(left, pts);
    scoreboard.append(row);
  }
}

// Input: only send direction (cardinal)
const keys = new Set();
window.addEventListener("keydown", (e) => {
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "w", "a", "s", "d", "W", "A", "S", "D"].includes(e.key)) {
    e.preventDefault();
  }
  keys.add(e.key);
  updateInputFromKeys();
});
window.addEventListener("keyup", (e) => {
  keys.delete(e.key);
  updateInputFromKeys();
});

function updateInputFromKeys() {
  let dx = 0;
  let dy = 0;

  const up = keys.has("ArrowUp") || keys.has("w") || keys.has("W");
  const down = keys.has("ArrowDown") || keys.has("s") || keys.has("S");
  const left = keys.has("ArrowLeft") || keys.has("a") || keys.has("A");
  const right = keys.has("ArrowRight") || keys.has("d") || keys.has("D");

  if (left && !right) dx = -1;
  if (right && !left) dx = 1;
  if (up && !down) dy = -1;
  if (down && !up) dy = 1;

  // prioritize horizontal if both pressed to keep consistent with server logic
  if (dx !== 0) dy = 0;

  state.input.dx = dx;
  state.input.dy = dy;
}

restartBtn.addEventListener("click", () => {
  if (!state.ws || state.ws.readyState !== 1) return;
  state.ws.send(JSON.stringify({ t: "restart" }));
});

// Rendering
function decodeTiles(base64) {
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function draw() {
  const map = state.map;
  if (!map) {
    requestAnimationFrame(draw);
    return;
  }

  const tiles = decodeTiles(map.tiles);
  const tile = 24;
  const w = map.width;
  const h = map.height;

  // Fit to canvas size exactly (keep simple, no scaling math)
  const desiredW = w * tile;
  const desiredH = h * tile;
  if (canvas.width !== desiredW || canvas.height !== desiredH) {
    canvas.width = desiredW;
    canvas.height = desiredH;
  }

  // Background
  ctx.fillStyle = "#070A13";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Floor / walls
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = tiles[y * w + x];
      if (v === 1) {
        ctx.fillStyle = "#111a3a";
        ctx.fillRect(x * tile, y * tile, tile, tile);
        ctx.fillStyle = "rgba(255,255,255,.05)";
        ctx.fillRect(x * tile, y * tile, tile, 1);
        ctx.fillRect(x * tile, y * tile, 1, tile);
      } else {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#0a1026" : "#091020";
        ctx.fillRect(x * tile, y * tile, tile, tile);
      }
    }
  }

  // Coins
  for (const c of state.coins) {
    const cx = c.x * tile + tile / 2;
    const cy = c.y * tile + tile / 2;
    ctx.beginPath();
    ctx.fillStyle = "#fbbf24";
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.strokeStyle = "rgba(0,0,0,.35)";
    ctx.lineWidth = 2;
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Players
  for (const p of state.players) {
    const px = p.x * tile + tile / 2;
    const py = p.y * tile + tile / 2;
    ctx.beginPath();
    ctx.fillStyle = p.color || "#93c5fd";
    ctx.arc(px, py, 8.5, 0, Math.PI * 2);
    ctx.fill();

    // outline
    ctx.beginPath();
    ctx.strokeStyle = p.id === state.playerId ? "rgba(255,255,255,.85)" : "rgba(0,0,0,.35)";
    ctx.lineWidth = 2;
    ctx.arc(px, py, 8.5, 0, Math.PI * 2);
    ctx.stroke();

    // tiny name tag
    ctx.font = "12px ui-sans-serif, system-ui, Segoe UI";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fillText(p.name, px + 1, py - 10 + 1);
    ctx.fillStyle = "rgba(229,231,235,.92)";
    ctx.fillText(p.name, px, py - 10);
  }

  requestAnimationFrame(draw);
}

// Network: send input at max 25Hz when changed or held
let lastSent = { dx: 999, dy: 999 };
function netLoop() {
  if (state.ws && state.ws.readyState === 1 && state.started) {
    const t = performance.now();
    const should = t - state.lastSentAt > 40; // 25Hz
    const changed = state.input.dx !== lastSent.dx || state.input.dy !== lastSent.dy;
    if (should && (changed || (state.input.dx !== 0 || state.input.dy !== 0))) {
      state.lastSentAt = t;
      lastSent = { dx: state.input.dx, dy: state.input.dy };
      state.ws.send(JSON.stringify({ t: "input", dx: state.input.dx, dy: state.input.dy }));
    }
  }
  setTimeout(netLoop, 20);
}

connect();
requestAnimationFrame(draw);
netLoop();

