// Лёгкий backend на Node.js/Express:
// - регистрация/логин (JWT)
// - синхронизация данных учёта по пользователю
// - принимает и "local_token_*" из фронтенда (для учебного режима)

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

const DATA_DIR = path.join(__dirname, "data");
const USERS_DIR = path.join(DATA_DIR, "users");
fs.mkdirSync(USERS_DIR, { recursive: true });

const DEFAULT_PROFILE = {
  currency: "RUB",
  syncServerUrl: "http://localhost:3000",
  autoSyncOnLogin: false,
};

function sanitizeUsername(username) {
  const u = String(username || "").trim();
  // Просто учебная проверка; можно расширять.
  if (!/^[a-zA-Z0-9_-]{3,40}$/.test(u)) return null;
  return u;
}

function userFile(username) {
  return path.join(USERS_DIR, `${username}.json`);
}

function readUser(username) {
  const f = userFile(username);
  if (!fs.existsSync(f)) {
    return {
      passwordHash: null,
      entries: [],
      customCategories: [],
      profile: { ...DEFAULT_PROFILE },
      updatedAt: new Date().toISOString(),
    };
  }

  const raw = fs.readFileSync(f, "utf8");
  const data = JSON.parse(raw);
  return {
    passwordHash: data.passwordHash ?? null,
    entries: Array.isArray(data.entries) ? data.entries : [],
    customCategories: Array.isArray(data.customCategories) ? data.customCategories : [],
    profile: { ...DEFAULT_PROFILE, ...(data.profile || {}) },
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}

function writeUser(username, user) {
  const f = userFile(username);
  const data = {
    passwordHash: user.passwordHash ?? null,
    entries: user.entries || [],
    customCategories: user.customCategories || [],
    profile: user.profile || { ...DEFAULT_PROFILE },
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(f, JSON.stringify(data, null, 2), "utf8");
}

function uniq(arr) {
  return Array.from(new Set(arr));
}

function mergeEntriesById(existingEntries, incomingEntries) {
  const map = new Map();
  for (const e of existingEntries || []) {
    if (e?.id) map.set(e.id, e);
  }

  for (const e of incomingEntries || []) {
    if (!e?.id) continue;
    const prev = map.get(e.id);
    if (!prev) {
      map.set(e.id, e);
      continue;
    }
    const prevTs = new Date(prev.date || 0).getTime();
    const eTs = new Date(e.date || 0).getTime();
    map.set(e.id, eTs >= prevTs ? e : prev);
  }

  return Array.from(map.values()).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

function getUsernameFromAuthorization(req) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return null;

  const token = authHeader.slice("Bearer ".length);

  // Учебная совместимость с фронтендом:
  // local_token_<username>_<timestamp>
  if (token.startsWith("local_token_")) {
    const rest = token.slice("local_token_".length);
    const username = rest.split("_")[0];
    return sanitizeUsername(username);
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return sanitizeUsername(decoded?.sub);
  } catch {
    return null;
  }
}

function requireUser(req, res, next) {
  const username = getUsernameFromAuthorization(req);
  if (!username) return res.status(401).json({ message: "Unauthorized" });
  req.userId = username;
  next();
}

// ---------- Auth ----------

app.post("/api/auth/register", async (req, res) => {
  try {
    const username = sanitizeUsername(req.body?.username);
    const password = String(req.body?.password || "");
    if (!username) return res.status(400).json({ message: "Некорректный логин." });
    if (!password || password.length < 4) return res.status(400).json({ message: "Пароль слишком короткий." });

    const user = readUser(username);
    if (user.passwordHash) return res.status(409).json({ message: "Пользователь уже существует." });

    const passwordHash = await bcrypt.hash(password, 10);
    user.passwordHash = passwordHash;
    user.profile = { ...DEFAULT_PROFILE, ...(user.profile || {}) };
    writeUser(username, user);

    const token = jwt.sign({ sub: username }, JWT_SECRET, { expiresIn: "30d" });
    return res.json({ token, userId: username });
  } catch (e) {
    return res.status(500).json({ message: e?.message || "Server error" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const username = sanitizeUsername(req.body?.username);
    const password = String(req.body?.password || "");
    if (!username) return res.status(400).json({ message: "Некорректный логин." });
    if (!password) return res.status(400).json({ message: "Пароль обязателен." });

    const user = readUser(username);
    if (!user.passwordHash) return res.status(404).json({ message: "Пользователь не найден." });

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ message: "Неверный пароль." });

    const token = jwt.sign({ sub: username }, JWT_SECRET, { expiresIn: "30d" });
    return res.json({ token, userId: username });
  } catch (e) {
    return res.status(500).json({ message: e?.message || "Server error" });
  }
});

// ---------- Sync ----------

app.get("/api/sync/me", requireUser, (req, res) => {
  const user = readUser(req.userId);
  return res.json({
    entries: user.entries || [],
    customCategories: user.customCategories || [],
    profile: user.profile || { ...DEFAULT_PROFILE },
  });
});

app.put("/api/sync/me", requireUser, (req, res) => {
  const incoming = req.body || {};
  const user = readUser(req.userId);

  const incomingEntries = Array.isArray(incoming.entries) ? incoming.entries : [];
  const incomingCustom = Array.isArray(incoming.customCategories) ? incoming.customCategories : [];
  const incomingProfile = incoming.profile && typeof incoming.profile === "object" ? incoming.profile : {};

  user.entries = mergeEntriesById(user.entries || [], incomingEntries);
  user.customCategories = uniq([...(user.customCategories || []), ...incomingCustom].map((x) => String(x).trim()).filter(Boolean));
  user.profile = { ...user.profile, ...incomingProfile };

  writeUser(req.userId, user);

  return res.json({
    entries: user.entries || [],
    customCategories: user.customCategories || [],
    profile: user.profile || { ...DEFAULT_PROFILE },
  });
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Expenses sync backend running on http://localhost:${PORT}`);
});

