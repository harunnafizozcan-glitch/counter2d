import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import crypto from "crypto";

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const TICK_HZ = 20;
const MAX_PLAYERS_PER_ROOM = 4;
const MIN_PLAYERS_TO_START = 2;
const ROOM_IDLE_MS = 1000 * 60 * 5;

const app = express();
app.use(express.static("public", { extensions: ["html"] }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

function nowMs() {
  return Date.now();
}

function uid() {
  return crypto.randomBytes(8).toString("hex");
}

// Deterministic RNG (LCG) for map generation
function makeRng(seed) {
  let s = seed >>> 0;
  return function rand() {
    // LCG constants (Numerical Recipes)
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function hashSeed(str) {
  // 32-bit seed from string
  const h = crypto.createHash("sha256").update(str).digest();
  return h.readUInt32LE(0) >>> 0;
}

function generateMap(seedStr) {
  const seed = hashSeed(seedStr);
  const rand = makeRng(seed);

  const width = 40;
  const height = 26;
  const wallDensity = 0.12 + rand() * 0.06; // 12–18%
  const coinCount = 22 + Math.floor(rand() * 18); // 22–39

  // 0 = floor, 1 = wall
  const tiles = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if (edge) {
        tiles[y * width + x] = 1;
        continue;
      }
      const v = rand() < wallDensity ? 1 : 0;
      tiles[y * width + x] = v;
    }
  }

  // Carve a few random corridors to avoid boxed maps
  for (let i = 0; i < 8; i++) {
    const horizontal = rand() < 0.5;
    if (horizontal) {
      const y = 2 + Math.floor(rand() * (height - 4));
      const x0 = 1 + Math.floor(rand() * (width - 2));
      const len = 6 + Math.floor(rand() * 16);
      for (let x = x0; x < clamp(x0 + len, 1, width - 2); x++) tiles[y * width + x] = 0;
    } else {
      const x = 2 + Math.floor(rand() * (width - 4));
      const y0 = 1 + Math.floor(rand() * (height - 2));
      const len = 5 + Math.floor(rand() * 14);
      for (let y = y0; y < clamp(y0 + len, 1, height - 2); y++) tiles[y * width + x] = 0;
    }
  }

  const coins = [];
  const isWalkable = (x, y) => tiles[y * width + x] === 0;

  let tries = 0;
  while (coins.length < coinCount && tries < coinCount * 50) {
    tries++;
    const x = 1 + Math.floor(rand() * (width - 2));
    const y = 1 + Math.floor(rand() * (height - 2));
    if (!isWalkable(x, y)) continue;
    if (coins.some((c) => c.x === x && c.y === y)) continue;
    coins.push({ x, y, id: uid().slice(0, 6) });
  }

  // Spawns at 4 corners-ish (walkable forced)
  const spawns = [
    { x: 2, y: 2 },
    { x: width - 3, y: 2 },
    { x: 2, y: height - 3 },
    { x: width - 3, y: height - 3 }
  ];
  for (const s of spawns) tiles[s.y * width + s.x] = 0;

  return { seedStr, width, height, tiles: Buffer.from(tiles).toString("base64"), coins, spawns };
}

function isWall(map, x, y) {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return true;
  const tiles = Buffer.from(map.tiles, "base64");
  return tiles[y * map.width + x] === 1;
}

function pickColor(i) {
  const colors = ["#4f46e5", "#22c55e", "#f97316", "#ef4444"];
  return colors[i % colors.length];
}

class Room {
  constructor() {
    this.id = uid();
    this.createdAt = nowMs();
    this.lastActiveAt = nowMs();
    this.started = false;
    this.seedStr = `${nowMs()}-${this.id}`;
    this.map = generateMap(this.seedStr);
    this.players = new Map(); // playerId -> player
  }

  hasSpace() {
    return this.players.size < MAX_PLAYERS_PER_ROOM;
  }

  isJoinable() {
    return !this.started && this.hasSpace();
  }

  addPlayer(ws) {
    const playerId = uid();
    const idx = this.players.size;
    const spawn = this.map.spawns[idx % this.map.spawns.length];
    const player = {
      id: playerId,
      name: `P${idx + 1}`,
      color: pickColor(idx),
      x: spawn.x,
      y: spawn.y,
      score: 0,
      lastInput: { dx: 0, dy: 0 },
      connected: true
    };
    this.players.set(playerId, player);
    ws.playerId = playerId;
    ws.roomId = this.id;
    this.lastActiveAt = nowMs();
    return player;
  }

  removePlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = false;
    this.players.delete(playerId);
    this.lastActiveAt = nowMs();
  }

  maybeStart() {
    if (!this.started && this.players.size >= MIN_PLAYERS_TO_START) {
      this.started = true;
      this.seedStr = `${nowMs()}-${this.id}`; // new seed at start
      this.map = generateMap(this.seedStr);
      // reset spawns & scores
      let i = 0;
      for (const p of this.players.values()) {
        const s = this.map.spawns[i % this.map.spawns.length];
        p.x = s.x;
        p.y = s.y;
        p.score = 0;
        i++;
      }
      this.broadcast({ t: "start", roomId: this.id, map: this.map, players: [...this.players.values()] });
    }
  }

  setInput(playerId, input) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.lastInput = {
      dx: clamp(Number(input?.dx ?? 0), -1, 1),
      dy: clamp(Number(input?.dy ?? 0), -1, 1)
    };
    this.lastActiveAt = nowMs();
  }

  step() {
    if (!this.started) return;
    const coinByKey = new Map(this.map.coins.map((c) => [`${c.x},${c.y}`, c]));

    let coinsChanged = false;
    for (const p of this.players.values()) {
      const { dx, dy } = p.lastInput;
      if (!dx && !dy) continue;
      // allow only cardinal movement to keep it simple/fair
      const mdx = dx !== 0 ? Math.sign(dx) : 0;
      const mdy = mdx !== 0 ? 0 : (dy !== 0 ? Math.sign(dy) : 0);
      const nx = p.x + mdx;
      const ny = p.y + mdy;
      if (isWall(this.map, nx, ny)) continue;
      p.x = nx;
      p.y = ny;

      const key = `${p.x},${p.y}`;
      const coin = coinByKey.get(key);
      if (coin) {
        p.score += 1;
        // remove coin and spawn a new one elsewhere
        this.map.coins = this.map.coins.filter((c) => c.id !== coin.id);
        coinsChanged = true;
      }
    }

    if (coinsChanged) {
      // respawn coins to keep the game flowing (same count)
      const target = 32;
      if (this.map.coins.length < target) {
        const rand = makeRng(hashSeed(`${this.map.seedStr}-${nowMs()}`));
        const tiles = Buffer.from(this.map.tiles, "base64");
        const isWalkable = (x, y) => tiles[y * this.map.width + x] === 0;
        let tries = 0;
        while (this.map.coins.length < target && tries < 500) {
          tries++;
          const x = 1 + Math.floor(rand() * (this.map.width - 2));
          const y = 1 + Math.floor(rand() * (this.map.height - 2));
          if (!isWalkable(x, y)) continue;
          if (this.map.coins.some((c) => c.x === x && c.y === y)) continue;
          this.map.coins.push({ x, y, id: uid().slice(0, 6) });
        }
      }
    }

    this.broadcast({
      t: "state",
      roomId: this.id,
      players: [...this.players.values()],
      coins: this.map.coins
    });
  }

  broadcast(obj) {
    const msg = JSON.stringify(obj);
    for (const client of wss.clients) {
      if (client.readyState !== 1) continue;
      if (client.roomId !== this.id) continue;
      client.send(msg);
    }
  }
}

const rooms = new Map(); // roomId -> Room

function getOrCreateJoinableRoom() {
  for (const r of rooms.values()) {
    if (r.isJoinable()) return r;
  }
  const r = new Room();
  rooms.set(r.id, r);
  return r;
}

function getRoom(roomId) {
  return roomId ? rooms.get(roomId) : undefined;
}

function cleanupRooms() {
  const t = nowMs();
  for (const [id, r] of rooms) {
    if (r.players.size === 0 && t - r.lastActiveAt > ROOM_IDLE_MS) rooms.delete(id);
  }
}

wss.on("connection", (ws) => {
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }

    if (msg.t === "join") {
      const room = getOrCreateJoinableRoom();
      const player = room.addPlayer(ws);
      ws.send(
        JSON.stringify({
          t: "joined",
          roomId: room.id,
          playerId: player.id,
          started: room.started,
          map: room.map,
          players: [...room.players.values()]
        })
      );
      room.broadcast({ t: "players", roomId: room.id, players: [...room.players.values()] });
      room.maybeStart();
      return;
    }

    if (msg.t === "input") {
      const room = getRoom(ws.roomId);
      if (!room) return;
      room.setInput(ws.playerId, msg);
      return;
    }

    if (msg.t === "restart") {
      const room = getRoom(ws.roomId);
      if (!room) return;
      room.started = false;
      room.maybeStart();
      return;
    }
  });

  ws.on("close", () => {
    const room = getRoom(ws.roomId);
    if (!room) return;
    room.removePlayer(ws.playerId);
    room.broadcast({ t: "players", roomId: room.id, players: [...room.players.values()] });
    room.lastActiveAt = nowMs();
  });
});

setInterval(() => {
  for (const r of rooms.values()) r.step();
  cleanupRooms();
}, Math.floor(1000 / TICK_HZ));

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Server running on http://localhost:${PORT}`);
});

