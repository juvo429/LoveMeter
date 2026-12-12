import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  get,
  remove,
  onValue,
  runTransaction,
  query,
  orderByChild,
  limitToFirst,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const TOTAL_HEARTS = 15;
const MIDDLE_INDEX = 7;
const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_KEY = "lovemeter_session_v1";

const appEl = document.getElementById("app");

const QUESTIONS = Array.isArray(window.LOVEMETER_QUESTIONS)
  ? window.LOVEMETER_QUESTIONS.map((q) => String(q).trim()).filter(Boolean)
  : [];

const EXCLUSIVE_GROUPS = Array.isArray(window.LOVEMETER_EXCLUSIVE_GROUPS)
  ? window.LOVEMETER_EXCLUSIVE_GROUPS.map((group) =>
      Array.isArray(group) ? group.map((q) => String(q).trim()).filter(Boolean) : []
    ).filter((group) => group.length > 1)
  : [];

// --- Firebase initialization ---
function isFirebaseConfigured() {
  const cfg = window.FIREBASE_CONFIG;
  return Boolean(
    cfg &&
      typeof cfg.apiKey === "string" &&
      cfg.apiKey &&
      !cfg.apiKey.startsWith("PASTE_") &&
      typeof cfg.databaseURL === "string" &&
      cfg.databaseURL &&
      !cfg.databaseURL.includes("PASTE_")
  );
}

let db = null;
if (isFirebaseConfigured()) {
  try {
    const firebaseApp = initializeApp(window.FIREBASE_CONFIG);
    db = getDatabase(firebaseApp);
  } catch (err) {
    console.error("Firebase init failed:", err);
  }
}

// --- Client state ---
const client = {
  playerId: getOrCreatePlayerId(),
  roomCode: null,
  slot: null, // "p1" | "p2"
  room: null,
  roomUnsub: null,
  scoreboardUnsub: null,
  scoreboardRows: [],
  homeName: "",
  homeCode: new URLSearchParams(window.location.search).get("room")?.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "",
  homeError: "",
  busy: false,
  copied: false,
  infoTick: 0,
  infoTimer: null,
  // Per-question local selection
  questionKey: null,
  selectedAnswer: null,
  // Completion scoreboard opt-in
  completeRoundKey: null,
  scoreChoice: null, // "yes" | "no" | null
  scoreSent: false,
  renderedView: null
};

function getOrCreatePlayerId() {
  try {
    const existing = sessionStorage.getItem("lovemeter_pid");
    if (existing) return existing;
    const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    sessionStorage.setItem("lovemeter_pid", id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }
}

function saveSession(roomCode, slot) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode, slot, playerId: client.playerId }));
  } catch {
    // ignore storage errors
  }
}

function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

function loadSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function generateRoomCode() {
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return code;
}

function buildQuestionOrder() {
  const excluded = new Set();
  for (const group of EXCLUSIVE_GROUPS) {
    const present = group.filter((q) => QUESTIONS.includes(q));
    if (present.length > 1) {
      const keep = present[Math.floor(Math.random() * present.length)];
      for (const q of present) {
        if (q !== keep) excluded.add(q);
      }
    }
  }

  const arr = [];
  for (let i = 0; i < QUESTIONS.length; i++) {
    if (!excluded.has(QUESTIONS[i])) arr.push(i);
  }
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeHistory(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(Boolean);
  return Object.keys(raw)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => raw[k])
    .filter(Boolean);
}

function normalizeOrder(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return Object.keys(raw)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => raw[k]);
}

function censorName(name) {
  const s = String(name || "").trim();
  if (!s) return "**";
  return "*".repeat(Math.max(s.length - 2, 1)) + s.slice(-2);
}

// --- Shared SVG helpers ---
function renderBrand(variant = "sub", clickable = false) {
  const archSize = variant === "home" ? [136, 50] : variant === "room" ? [96, 36] : [80, 30];
  const chevSize = variant === "home" ? [80, 36] : variant === "room" ? [56, 26] : [48, 22];
  const cls = variant === "home" ? "brand brand--home" : variant === "room" ? "brand brand--room" : "brand";
  const inner = `
      <svg class="brand__arch" aria-hidden="true" width="${archSize[0]}" height="${archSize[1]}" viewBox="0 0 96 36">
        <path d="M8 34C8 4 44 0 48 26C52 0 88 4 88 34" fill="none" stroke="#B0245F" stroke-width="5" stroke-linecap="round"></path>
      </svg>
      <h1 class="brand__title">CompatibilityMeter</h1>
      <svg class="brand__chev" aria-hidden="true" width="${chevSize[0]}" height="${chevSize[1]}" viewBox="0 0 64 30">
        <path d="M6 4L32 26L58 4" fill="none" stroke="#B0245F" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></path>
      </svg>
  `;
  if (clickable) {
    return `<button id="btn-brand-home" class="${cls} brand--clickable" type="button" aria-label="Back to Home" title="Back to Home">${inner}</button>`;
  }
  return `<div class="${cls}">${inner}</div>`;
}

function renderPinSvg() {
  return `<svg class="heart-pin" aria-hidden="true" viewBox="0 0 20 26" width="18" height="24"><path d="M10 25C10 25 2 15 2 9a8 8 0 0 1 16 0c0 6-8 16-8 16Z" fill="#B0245F"></path><circle cx="10" cy="9" r="3" fill="#FFFFFF"></circle></svg>`;
}

function renderTrack({ step, p1Name, p2Name, mode = "game", animateSlide = false }) {
  const met = step >= MIDDLE_INDEX;
  const isInfo = mode === "info";
  const heartsHtml = Array.from({ length: TOTAL_HEARTS }, (_, i) => {
    const isA = !met && i === step;
    const isB = !met && i === TOTAL_HEARTS - 1 - step;
    const isMid = i === MIDDLE_INDEX;
    const active = isA || isB || (isMid && met);

    const desktopSize = isInfo
      ? isMid
        ? 108
        : isA || isB
        ? 80
        : 36
      : isA || isB || (isMid && met)
      ? 72
      : isMid
      ? 68
      : 34;

    const mobileSize = isMid ? 36 : 20;
    const fontSize = isInfo ? (isMid ? 24 : 17) : 16;
    const fill = active ? "#B0245F" : isMid ? "#F7A8C7" : "#FFFFFF";
    const label = isA ? p1Name : isB ? p2Name : isMid && met ? "Met!" : "";
    const slotCls = active ? "heart-slot player" : "heart-slot";

    return `
      <div class="${slotCls}">
        ${active ? renderPinSvg() : ""}
        <div class="heart-wrap" style="--heart-size:${desktopSize}px; --heart-size-mobile:${mobileSize}px; --heart-font:${fontSize}px;">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="100%" height="100%" style="display:block">
            <path d="M12 21C5 16 2 12.5 2 8.5C2 5.4 4.4 3 7.3 3C9.3 3 11.1 4.1 12 5.8C12.9 4.1 14.7 3 16.7 3C19.6 3 22 5.4 22 8.5C22 12.5 19 16 12 21Z" fill="${fill}" stroke="#B0245F" stroke-width="1.2"></path>
          </svg>
          ${label ? `<span class="heart-label">${escapeHtml(label)}</span>` : ""}
        </div>
      </div>
    `;
  }).join("");

  const trackCls = isInfo
    ? `track track--info${animateSlide ? " track--slide" : ""}`
    : "track";
  const aria = met
    ? `${p1Name} and ${p2Name} met at the middle heart`
    : `${p1Name} and ${p2Name} are each ${step} hearts along, ${MIDDLE_INDEX - step} from the middle`;

  return `<div class="${trackCls}" role="img" aria-label="${escapeHtml(aria)}">${heartsHtml}</div>`;
}

// --- Firebase actions ---
function detachListeners() {
  if (client.roomUnsub) {
    client.roomUnsub();
    client.roomUnsub = null;
  }
  if (client.scoreboardUnsub) {
    client.scoreboardUnsub();
    client.scoreboardUnsub = null;
  }
  stopInfoTimer();
}

function stopInfoTimer() {
  if (client.infoTimer) {
    clearInterval(client.infoTimer);
    client.infoTimer = null;
  }
}

function subscribeToRoom(code) {
  if (client.roomUnsub) client.roomUnsub();
  const roomRef = ref(db, `rooms/${code}`);
  const unsub = onValue(
    roomRef,
    (snapshot) => {
      const data = snapshot.val();
      if (!data) {
        leaveRoomToHome("Room was closed or not found.");
        return;
      }
      client.room = data;
      render();
    },
    (err) => {
      console.error("Room listener error:", err);
      leaveRoomToHome("Connection lost. Please rejoin the room.");
    }
  );
  client.roomUnsub = unsub;
}

function subscribeToScoreboard() {
  if (client.scoreboardUnsub || !db) return;
  const sbQuery = query(ref(db, "scoreboard"), orderByChild("count"), limitToFirst(25));
  client.scoreboardUnsub = onValue(sbQuery, (snapshot) => {
    const rows = [];
    snapshot.forEach((child) => {
      const val = child.val();
      if (val && typeof val.count === "number") {
        rows.push({ id: child.key, ...val });
      }
    });
    rows.sort((a, b) => a.count - b.count || (a.ts || 0) - (b.ts || 0));
    client.scoreboardRows = rows;
    renderScoreboardOnly();
  });
}

async function createRoom(rawName) {
  const name = rawName.trim().slice(0, 8);
  if (!name) {
    setHomeError("Please enter your name.");
    return;
  }
  if (!db) {
    setHomeError("Firebase is not configured yet. Add your config to firebase-config.js.");
    return;
  }

  client.busy = true;
  client.homeError = "";
  updateHomeButtons();

  try {
    let code = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate = generateRoomCode();
      const snap = await get(ref(db, `rooms/${candidate}`));
      if (!snap.exists()) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      setHomeError("Could not generate a free room code. Please try again.");
      return;
    }

    const roomData = {
      code,
      status: "waiting",
      createdAt: serverTimestamp(),
      round: 1,
      step: 0,
      questionNum: 1,
      questionOrder: buildQuestionOrder(),
      players: {
        p1: {
          id: client.playerId,
          name,
          infoReady: false,
          answer: null,
          ready: false,
          nextReady: false
        },
        p2: null
      },
      history: [],
      lastResult: null,
      scoreboardSubmitted: false
    };

    await set(ref(db, `rooms/${code}`), roomData);
    client.roomCode = code;
    client.slot = "p1";
    client.room = roomData;
    saveSession(code, "p1");
    subscribeToRoom(code);
    render();
  } catch (err) {
    console.error(err);
    setHomeError("Failed to create room. Check your Firebase Realtime Database rules.");
  } finally {
    client.busy = false;
    updateHomeButtons();
  }
}

async function joinRoom(rawName, rawCode) {
  const name = rawName.trim().slice(0, 8);
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!name) {
    setHomeError("Please enter your name.");
    return;
  }
  if (code.length < 4) {
    setHomeError("Please enter a valid room code.");
    return;
  }
  if (!db) {
    setHomeError("Firebase is not configured yet. Add your config to firebase-config.js.");
    return;
  }

  client.busy = true;
  client.homeError = "";
  updateHomeButtons();

  try {
    const roomRef = ref(db, `rooms/${code}`);
    const existingSnap = await get(roomRef);
    if (!existingSnap.exists()) {
      setHomeError("Room not found. Double-check the code.");
      return;
    }

    let assignedSlot = null;
    let rejection = "";

    const tx = await runTransaction(roomRef, (current) => {
      assignedSlot = null;
      rejection = "";

      if (!current) {
        return current; // let Firebase fetch server state on initial optimistic null pass
      }
      const players = current.players || {};
      if (players.p1 && players.p1.id === client.playerId) {
        assignedSlot = "p1";
        players.p1.name = name;
        current.players = players;
        return current;
      }
      if (players.p2 && players.p2.id === client.playerId) {
        assignedSlot = "p2";
        players.p2.name = name;
        current.players = players;
        return current;
      }
      if (players.p2) {
        rejection = "This room already has two players.";
        return; // abort
      }

      assignedSlot = "p2";
      players.p2 = {
        id: client.playerId,
        name,
        infoReady: false,
        answer: null,
        ready: false,
        nextReady: false
      };
      current.players = players;
      if (current.status === "waiting") {
        current.status = "info";
      }
      return current;
    });

    if (!tx.committed || !tx.snapshot.exists() || !assignedSlot) {
      setHomeError(rejection || "Room not found. Double-check the code.");
      return;
    }

    client.roomCode = code;
    client.slot = assignedSlot;
    client.room = tx.snapshot.val();
    saveSession(code, assignedSlot);
    subscribeToRoom(code);
    render();
  } catch (err) {
    console.error(err);
    setHomeError("Failed to join room. Check your connection and Firebase rules.");
  } finally {
    client.busy = false;
    updateHomeButtons();
  }
}

async function markInfoReady() {
  if (!db || !client.roomCode || !client.slot) return;
  const roomRef = ref(db, `rooms/${client.roomCode}`);
  await runTransaction(roomRef, (current) => {
    if (!current || current.status !== "info" || !current.players?.[client.slot]) return current;
    current.players[client.slot].infoReady = true;
    if (current.players.p1?.infoReady && current.players.p2?.infoReady) {
      current.status = "playing";
    }
    return current;
  });
}

async function submitQuestionReady() {
  if (!db || !client.roomCode || !client.slot || !client.selectedAnswer) return;
  const choice = client.selectedAnswer;
  const roomRef = ref(db, `rooms/${client.roomCode}`);

  await runTransaction(roomRef, (current) => {
    if (!current || current.status !== "playing" || !current.players?.[client.slot]) return current;
    if (current.players[client.slot].ready) return current;

    current.players[client.slot].answer = choice;
    current.players[client.slot].ready = true;

    const p1 = current.players.p1;
    const p2 = current.players.p2;
    if (p1?.ready && p2?.ready) {
      const order = normalizeOrder(current.questionOrder);
      const qIdx = order[(current.questionNum || 1) - 1];
      const qText = QUESTIONS[qIdx] || `Question ${current.questionNum}`;
      const matched = p1.answer === p2.answer;
      const newStep = matched ? Math.min(MIDDLE_INDEX, (current.step || 0) + 1) : current.step || 0;

      const hist = normalizeHistory(current.history);
      hist.push({
        questionNum: current.questionNum || 1,
        text: qText,
        p1Answer: p1.answer,
        p2Answer: p2.answer,
        matched
      });

      current.history = hist;
      current.step = newStep;
      current.lastResult = {
        questionNum: current.questionNum || 1,
        text: qText,
        p1Answer: p1.answer,
        p2Answer: p2.answer,
        matched,
        newStep
      };
      p1.nextReady = false;
      p2.nextReady = false;
      current.status = "reveal";
    }
    return current;
  });
}

async function markNextReady() {
  if (!db || !client.roomCode || !client.slot) return;
  const roomRef = ref(db, `rooms/${client.roomCode}`);

  await runTransaction(roomRef, (current) => {
    if (!current || current.status !== "reveal" || !current.players?.[client.slot]) return current;
    current.players[client.slot].nextReady = true;

    const p1 = current.players.p1;
    const p2 = current.players.p2;
    if (p1?.nextReady && p2?.nextReady) {
      const order = normalizeOrder(current.questionOrder);
      if ((current.step || 0) >= MIDDLE_INDEX) {
        current.status = "complete";
      } else if ((current.questionNum || 1) >= order.length) {
        current.status = "complete";
      } else {
        current.questionNum = (current.questionNum || 1) + 1;
        p1.answer = null;
        p1.ready = false;
        p1.nextReady = false;
        p2.answer = null;
        p2.ready = false;
        p2.nextReady = false;
        current.status = "playing";
      }
    }
    return current;
  });
}

async function submitScoreboardChoice() {
  if (client.scoreSent || !client.scoreChoice || !client.room) return;
  client.scoreSent = true;
  renderCompletionOptInOnly();

  if (client.scoreChoice === "yes" && db && !client.room.scoreboardSubmitted) {
    const p1Name = client.room.players?.p1?.name || "Player 1";
    const p2Name = client.room.players?.p2?.name || "Player 2";
    const entryId = `${client.roomCode}_r${client.room.round || 1}`;
    try {
      await runTransaction(ref(db, `rooms/${client.roomCode}/scoreboardSubmitted`), (curr) => {
        if (curr) return curr;
        return true;
      });
      await set(ref(db, `scoreboard/${entryId}`), {
        a: p1Name,
        b: p2Name,
        count: client.room.questionNum || 1,
        roomCode: client.roomCode,
        round: client.room.round || 1,
        ts: serverTimestamp()
      });
    } catch (err) {
      console.error("Failed to save score:", err);
    }
  }
}

async function undoScoreboardChoice() {
  if (!db || !client.roomCode || !client.room || !client.scoreSent) return;
  const entryId = `${client.roomCode}_r${client.room.round || 1}`;
  try {
    // Clear the shared opt-in first so both players see that the score is no longer approved.
    await runTransaction(ref(db, `rooms/${client.roomCode}/scoreboardSubmitted`), () => false);
    await remove(ref(db, `scoreboard/${entryId}`));
    client.scoreSent = false;
    client.scoreChoice = null;
    if (client.room) client.room.scoreboardSubmitted = false;
    renderCompletionOptInOnly();
  } catch (err) {
    console.error("Failed to undo scoreboard submission:", err);
    const status = document.getElementById("scoreboard-optin-status");
    if (status) status.textContent = "Could not undo right now. Please try again.";
  }
}

async function playAgain() {
  if (!db || !client.roomCode) return;
  const roomRef = ref(db, `rooms/${client.roomCode}`);
  await runTransaction(roomRef, (current) => {
    if (!current) return current;
    current.round = (current.round || 1) + 1;
    current.step = 0;
    current.questionNum = 1;
    current.questionOrder = buildQuestionOrder();
    current.history = [];
    current.lastResult = null;
    current.scoreboardSubmitted = false;
    if (current.players?.p1) {
      current.players.p1.answer = null;
      current.players.p1.ready = false;
      current.players.p1.nextReady = false;
      current.players.p1.infoReady = true;
    }
    if (current.players?.p2) {
      current.players.p2.answer = null;
      current.players.p2.ready = false;
      current.players.p2.nextReady = false;
      current.players.p2.infoReady = true;
    }
    current.status = "playing";
    return current;
  });
}

async function exitRoomToHome() {
  const code = client.roomCode;
  leaveRoomToHome();
  if (db && code) {
    try {
      await remove(ref(db, `rooms/${code}`));
    } catch (err) {
      console.error("Failed to remove room:", err);
    }
  }
}

function leaveRoomToHome(errorText = "") {
  detachListeners();
  clearSession();
  client.roomCode = null;
  client.slot = null;
  client.room = null;
  client.questionKey = null;
  client.selectedAnswer = null;
  client.completeRoundKey = null;
  client.scoreChoice = null;
  client.scoreSent = false;
  client.homeError = errorText;
  client.renderedView = null;
  if (window.location.search.includes("room=")) {
    window.history.replaceState({}, "", window.location.pathname);
  }
  render();
}

// --- Screen renderers ---
function setHomeError(msg) {
  client.homeError = msg;
  const el = document.getElementById("home-error");
  if (el) {
    el.textContent = msg;
    el.hidden = !msg;
  } else {
    render();
  }
}

function updateHomeButtons() {
  const createBtn = document.getElementById("btn-create");
  const joinBtn = document.getElementById("btn-join");
  if (createBtn) createBtn.disabled = client.busy;
  if (joinBtn) joinBtn.disabled = client.busy;
}

function renderHome() {
  client.renderedView = "home";
  stopInfoTimer();
  subscribeToScoreboard();
  appEl.innerHTML = `
    <main class="screen screen--home">
      ${renderBrand("home")}
      <p class="home-subtitle">Answer yes or no together. Every match brings your hearts one step closer.</p>
      <div class="home-card">
        <label class="field-label" for="n">Your name</label>
        <input id="n" class="pill-input" placeholder="Enter your name" maxlength="8" autocomplete="off" value="${escapeHtml(client.homeName)}">
        <button id="btn-create" class="btn-primary" type="button">Create Room</button>
        <label class="field-label" for="c">Have a code?</label>
        <div class="join-row">
          <input id="c" class="pill-input" placeholder="Insert join code" maxlength="6" autocomplete="off" value="${escapeHtml(client.homeCode)}">
          <button id="btn-join" class="btn-join" type="button">Join</button>
        </div>
        <p id="home-error" class="error-msg" ${client.homeError ? "" : "hidden"}>${escapeHtml(client.homeError)}</p>
      </div>
      <section class="scoreboard-box scoreboard-box--home" aria-labelledby="home-scoreboard-title">
        <h3 id="home-scoreboard-title">CompatibilityMeter Scoreboard</h3>
        <p class="scoreboard-home-hint">Scroll down to see the couples who made it!</p>
        <div id="home-scoreboard-list" class="scoreboard-list">
          ${buildHomeScoreboardRowsHtml()}
        </div>
      </section>
      <img class="mascot mascot--home" src="mascot.png" alt="Hand-drawn creature making a heart with its hands">
    </main>
  `;

  const nameInput = document.getElementById("n");
  const codeInput = document.getElementById("c");
  nameInput.addEventListener("input", (e) => {
    client.homeName = e.target.value;
    if (client.homeError) setHomeError("");
  });
  codeInput.addEventListener("input", (e) => {
    const cleaned = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    e.target.value = cleaned;
    client.homeCode = cleaned;
    if (client.homeError) setHomeError("");
  });
  codeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinRoom(nameInput.value, codeInput.value);
  });
  document.getElementById("btn-create").addEventListener("click", () => {
    createRoom(nameInput.value);
  });
  document.getElementById("btn-join").addEventListener("click", () => {
    joinRoom(nameInput.value, codeInput.value);
  });
}

function renderRoom(room) {
  client.renderedView = "room";
  stopInfoTimer();
  const p1 = room.players?.p1;
  const p2 = room.players?.p2;
  const joinUrl = `${window.location.origin}${window.location.pathname}?room=${room.code}`;
  const isP1 = client.slot === "p1";

  appEl.innerHTML = `
    <main class="screen screen--room">
      ${renderBrand("room")}
      <div class="room-grid">
        <div class="room-card">
          <h2 class="room-desktop-only">Invite your person</h2>
          <div class="room-desktop-only">Room code</div>
          <div class="room-code-box">${escapeHtml(room.code)}</div>
          <div class="room-desktop-only">Join link</div>
          <div class="room-link-box">${escapeHtml(joinUrl)}</div>
          <button id="btn-copy" class="btn-copy" type="button">${client.copied ? "Copied! ✓" : "Copy link"}</button>
        </div>
        <div class="room-card">
          <h2>Players</h2>
          <div class="player-pill">
            <strong>${escapeHtml(p1?.name || "Player 1")}${isP1 ? " (you)" : ""}</strong>
            <span>Joined</span>
          </div>
          ${
            p2
              ? `<div class="player-pill"><strong>${escapeHtml(p2.name)}${!isP1 ? " (you)" : ""}</strong><span>Joined</span></div>`
              : `<div class="player-pill player-pill--waiting"><strong>Player 2</strong><span>Waiting...</span></div>`
          }
          <p class="room-note-desktop">The game starts automatically when you are both in.</p>
        </div>
      </div>
      <div class="room-footer">
        <p class="room-note-mobile">The game starts automatically when you are both in.</p>
        <button id="btn-room-back" class="btn-back" type="button">Back</button>
      </div>
      <img class="mascot mascot--room" src="mascot.png" alt="Hand-drawn creature making a heart with its hands">
    </main>
  `;

  document.getElementById("btn-room-back").addEventListener("click", () => {
    exitRoomToHome();
  });

  document.getElementById("btn-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      client.copied = true;
      document.getElementById("btn-copy").textContent = "Copied! ✓";
      setTimeout(() => {
        client.copied = false;
        const btn = document.getElementById("btn-copy");
        if (btn) btn.textContent = "Copy link";
      }, 2000);
    } catch {
      // fallback select
    }
  });
}

function getInfoStepAndCaption(tick) {
  const step = Math.max(0, Math.min(MIDDLE_INDEX, tick - 4));
  const met = step === MIDDLE_INDEX;
  const caption = met
    ? "You met in the middle!"
    : step === 0
    ? "Start at opposite ends"
    : "A match! One heart closer";
  return { step, caption };
}

function renderInfo(room) {
  const p1Name = room.players?.p1?.name || "Alex";
  const p2Name = room.players?.p2?.name || "Sam";
  const myReady = Boolean(room.players?.[client.slot]?.infoReady);
  const partnerSlot = client.slot === "p1" ? "p2" : "p1";
  const partnerName = room.players?.[partnerSlot]?.name || "Partner";
  const partnerReady = Boolean(room.players?.[partnerSlot]?.infoReady);

  if (client.renderedView !== "info") {
    client.renderedView = "info";
    client.infoTick = 0;
    const { step, caption } = getInfoStepAndCaption(client.infoTick);

    appEl.innerHTML = `
      <main class="screen screen--info">
        ${renderBrand("sub", true)}
        <div id="info-track-host">
          ${renderTrack({ step, p1Name, p2Name, mode: "info", animateSlide: true })}
        </div>
        <div id="info-caption" class="info-caption" aria-live="off">${escapeHtml(caption)}</div>
        <div class="info-cards">
          <div class="info-card info-card--rise" style="animation-delay: 0.4s">
            <h2>Answer</h2>Pick Yes or No, then tap Ready.
          </div>
          <div class="info-card info-card--rise" style="animation-delay: 0.8s">
            <h2>Match</h2>Same answer? You each move one heart closer.
          </div>
          <div class="info-card info-card--rise" style="animation-delay: 1.2s">
            <h2>Meet</h2>Reach the big heart in as few questions as you can.
          </div>
        </div>
        <button id="btn-info-next" class="btn-action" type="button" ${myReady ? "disabled" : ""}>
          ${myReady ? `Waiting for ${escapeHtml(partnerName)}...` : "Next"}
        </button>
        <div id="info-partner-badge" class="ready-badge" ${partnerReady && !myReady ? "" : "hidden"}>
          ${escapeHtml(partnerName)} is ready
        </div>
      </main>
    `;

    document.getElementById("btn-info-next").addEventListener("click", () => {
      markInfoReady();
    });
    document.getElementById("btn-brand-home").addEventListener("click", () => {
      exitRoomToHome();
    });

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      stopInfoTimer();
      client.infoTimer = setInterval(() => {
        client.infoTick = (client.infoTick + 1) % 15;
        const { step: nextStep, caption: nextCaption } = getInfoStepAndCaption(client.infoTick);
        const host = document.getElementById("info-track-host");
        const cap = document.getElementById("info-caption");
        if (host) host.innerHTML = renderTrack({ step: nextStep, p1Name, p2Name, mode: "info", animateSlide: false });
        if (cap) cap.textContent = nextCaption;
      }, 700);
    }
  } else {
    const btn = document.getElementById("btn-info-next");
    if (btn) {
      btn.disabled = myReady;
      btn.textContent = myReady ? `Waiting for ${partnerName}...` : "Next";
    }
    const badge = document.getElementById("info-partner-badge");
    if (badge) {
      badge.hidden = !(partnerReady && !myReady);
      badge.textContent = `${partnerName} is ready`;
    }
  }
}

function renderQuestion(room) {
  stopInfoTimer();
  const p1Name = room.players?.p1?.name || "Player 1";
  const p2Name = room.players?.p2?.name || "Player 2";
  const step = room.step || 0;
  const qNum = room.questionNum || 1;
  const key = `${room.round || 1}-${qNum}`;

  if (client.questionKey !== key) {
    client.questionKey = key;
    client.selectedAnswer = room.players?.[client.slot]?.answer || null;
  }

  const order = normalizeOrder(room.questionOrder);
  const hasQuestions = QUESTIONS.length > 0 && order.length >= qNum;
  const questionText = hasQuestions ? QUESTIONS[order[qNum - 1]] : null;

  const me = room.players?.[client.slot];
  const partnerSlot = client.slot === "p1" ? "p2" : "p1";
  const partner = room.players?.[partnerSlot];
  const myReady = Boolean(me?.ready);
  const partnerReady = Boolean(partner?.ready);
  const partnerName = partner?.name || "Partner";

  if (!hasQuestions) {
    client.renderedView = "no-questions";
    appEl.innerHTML = `
      <main class="screen screen--game">
        ${renderBrand("sub", true)}
        ${renderTrack({ step, p1Name, p2Name, mode: "game" })}
        <div class="question-card">
          <h2>No questions loaded yet.</h2>
          <p style="margin: 12px 0 0; line-height: 1.5;">
            Add your questions into <code>questions.js</code> (or paste them in chat) and push to GitHub to play!
          </p>
        </div>
        <button id="btn-back-home" class="btn-home-outline" type="button">Home</button>
      </main>
    `;
    document.getElementById("btn-brand-home").addEventListener("click", () => exitRoomToHome());
    document.getElementById("btn-back-home").addEventListener("click", () => exitRoomToHome());
    return;
  }

  const activeChoice = myReady ? me.answer : client.selectedAnswer;
  const yesSelected = activeChoice === "Yes";
  const noSelected = activeChoice === "No";

  client.renderedView = `playing-${key}`;
  appEl.innerHTML = `
    <main class="screen screen--game">
      ${renderBrand("sub", true)}
      ${renderTrack({ step, p1Name, p2Name, mode: "game" })}
      <div class="question-card">
        <h2>${escapeHtml(questionText)}</h2>
      </div>
      <div class="answer-row">
        <button id="btn-yes" class="answer-btn" type="button" aria-pressed="${yesSelected}" ${myReady ? "disabled" : ""}>
          Yes${yesSelected ? " ✓" : ""}
        </button>
        <button id="btn-no" class="answer-btn" type="button" aria-pressed="${noSelected}" ${myReady ? "disabled" : ""}>
          No${noSelected ? " ✓" : ""}
        </button>
      </div>
      <button id="btn-ready" class="btn-action" type="button" ${!activeChoice || myReady ? "disabled" : ""}>
        ${myReady ? `Waiting for ${escapeHtml(partnerName)}...` : "Ready"}
      </button>
      ${partnerReady ? `<div class="ready-badge">${escapeHtml(partnerName)} is ready</div>` : ""}
      <div class="game-meta">
        <span>Question ${qNum}</span>
        <span>Stage ${step} of ${MIDDLE_INDEX}</span>
      </div>
    </main>
  `;

  document.getElementById("btn-brand-home").addEventListener("click", () => {
    exitRoomToHome();
  });

  if (!myReady) {
    document.getElementById("btn-yes").addEventListener("click", () => {
      client.selectedAnswer = "Yes";
      renderQuestion(client.room);
    });
    document.getElementById("btn-no").addEventListener("click", () => {
      client.selectedAnswer = "No";
      renderQuestion(client.room);
    });
    document.getElementById("btn-ready").addEventListener("click", () => {
      submitQuestionReady();
    });
  }
}

function renderReveal(room) {
  stopInfoTimer();
  const res = room.lastResult;
  if (!res) return;

  client.renderedView = `reveal-${room.round}-${res.questionNum}`;
  const p1Name = room.players?.p1?.name || "Player 1";
  const p2Name = room.players?.p2?.name || "Player 2";
  const me = room.players?.[client.slot];
  const partnerSlot = client.slot === "p1" ? "p2" : "p1";
  const partner = room.players?.[partnerSlot];
  const myNext = Boolean(me?.nextReady);
  const partnerNext = Boolean(partner?.nextReady);
  const partnerName = partner?.name || "Partner";

  const iconSvg = res.matched
    ? `<svg class="result-icon--match" role="img" aria-label="Match" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="#FDE6EF"></circle><path d="M25 52L43 70L77 32" fill="none" stroke="#B0245F" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"></path></svg>`
    : `<svg class="result-icon--nomatch" role="img" aria-label="No match" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="#FFE1E1"></circle><path d="M30 30L70 70M70 30L30 70" fill="none" stroke="#B3261E" stroke-width="12" stroke-linecap="round"></path></svg>`;

  const detailHtml = res.matched
    ? `<div class="match-card">You both answered <span style="color: #B0245F">${escapeHtml(res.p1Answer)}</span></div>`
    : `<div class="nomatch-row">
         <div class="nomatch-card"><strong>${escapeHtml(p1Name)}</strong><div class="nomatch-answer">${escapeHtml(res.p1Answer)}</div></div>
         <div class="nomatch-card"><strong>${escapeHtml(p2Name)}</strong><div class="nomatch-answer">${escapeHtml(res.p2Answer)}</div></div>
       </div>`;

  appEl.innerHTML = `
    <main class="screen screen--reveal">
      ${renderBrand("sub", true)}
      ${renderTrack({ step: res.newStep, p1Name, p2Name, mode: "game" })}
      ${iconSvg}
      ${detailHtml}
      <button id="btn-next" class="btn-action" type="button" ${myNext ? "disabled" : ""}>
        ${myNext ? `Waiting for ${escapeHtml(partnerName)}...` : "Next"}
      </button>
      ${partnerNext && !myNext ? `<div class="ready-badge">${escapeHtml(partnerName)} is ready</div>` : ""}
      <div class="game-meta">
        <span>Question ${res.questionNum}</span>
        <span>Stage ${res.newStep} of ${MIDDLE_INDEX}</span>
      </div>
    </main>
  `;

  document.getElementById("btn-next").addEventListener("click", () => {
    markNextReady();
  });
  document.getElementById("btn-brand-home").addEventListener("click", () => {
    exitRoomToHome();
  });
}

function buildHomeScoreboardRowsHtml() {
  const rows = [...client.scoreboardRows];
  if (rows.length === 0) {
    return `<div class="score-row"><span>No scores recorded yet</span><strong>Be the first!</strong></div>`;
  }
  return rows.map((r, i) => {
    const label = `${i + 1}. ${censorName(r.a)} & ${censorName(r.b)}`;
    return `<div class="score-row"><span>${escapeHtml(label)}</span><strong>${r.count} questions</strong></div>`;
  }).join("");
}

function buildScoreboardRowsHtml(room) {
  const currentId = `${room.code}_r${room.round || 1}`;
  const rows = [...client.scoreboardRows];

  if (rows.length === 0) {
    return `<div class="score-row"><span>No scores recorded yet</span><strong>Be the first!</strong></div>`;
  }

  return rows
    .map((r, i) => {
      const isYou = r.id === currentId;
      const label = `${i + 1}. ${censorName(r.a)} & ${censorName(r.b)}${isYou ? " (you)" : ""}`;
      return `<div class="score-row${isYou ? " is-you" : ""}"><span>${escapeHtml(label)}</span><strong>${r.count} questions</strong></div>`;
    })
    .join("");
}

function renderScoreboardOnly() {
  const homeEl = document.getElementById("home-scoreboard-list");
  if (homeEl) homeEl.innerHTML = buildHomeScoreboardRowsHtml();
  const el = document.getElementById("scoreboard-list");
  if (el && client.room) el.innerHTML = buildScoreboardRowsHtml(client.room);
}

function renderCompletionOptInOnly() {
  const yesBtn = document.getElementById("btn-sb-yes");
  const noBtn = document.getElementById("btn-sb-no");
  const confirmBtn = document.getElementById("btn-sb-confirm");
  const undoBtn = document.getElementById("btn-sb-undo");
  if (!yesBtn || !noBtn || !confirmBtn) return;

  const yes = client.scoreChoice === "yes";
  const no = client.scoreChoice === "no";
  const ready = client.scoreChoice !== null && !client.scoreSent;

  yesBtn.setAttribute("aria-pressed", String(yes));
  noBtn.setAttribute("aria-pressed", String(no));
  confirmBtn.disabled = !ready;
  confirmBtn.classList.toggle("is-ready", ready || client.scoreSent);
  confirmBtn.textContent = client.scoreSent ? "Confirmed! ✓" : "Confirm";
  if (undoBtn) undoBtn.hidden = !(client.scoreSent && client.scoreChoice === "yes");
  yesBtn.disabled = client.scoreSent;
  noBtn.disabled = client.scoreSent;
}

function renderCompletion(room) {
  stopInfoTimer();
  subscribeToScoreboard();

  const roundKey = `${room.code}-${room.round || 1}`;
  if (client.completeRoundKey !== roundKey) {
    client.completeRoundKey = roundKey;
    client.scoreChoice = room.scoreboardSubmitted ? "yes" : null;
    client.scoreSent = Boolean(room.scoreboardSubmitted);
  } else if (room.scoreboardSubmitted && !client.scoreSent) {
    client.scoreChoice = "yes";
    client.scoreSent = true;
  } else if (!room.scoreboardSubmitted && client.scoreSent && client.scoreChoice === "yes") {
    // Keep both partners' completion screens in sync when either partner undoes the opt-in.
    client.scoreChoice = null;
    client.scoreSent = false;
  }

  const p1Name = room.players?.p1?.name || "Player 1";
  const p2Name = room.players?.p2?.name || "Player 2";
  const history = normalizeHistory(room.history);
  const agreed = history.filter((h) => h.matched);
  const disagreed = history.filter((h) => !h.matched);
  const metInMiddle = (room.step || 0) >= MIDDLE_INDEX;
  const totalQ = history.length || room.questionNum || 0;
  const questionOrder = normalizeOrder(room.questionOrder);
  const ranOutOfQuestions = questionOrder.length > 0 && history.length >= questionOrder.length;

  // Show the full-screen joke only after every question in this game's deck has been used.
  // Reaching the middle heart before exhausting the deck still shows the normal results.
  if (ranOutOfQuestions) {
    client.renderedView = `question-deck-exhausted-${roundKey}`;
    appEl.innerHTML = `
      <main class="screen screen--question-exhausted">
        <div class="question-exhausted__shade" aria-hidden="true"></div>
        <h1 class="question-exhausted__message">Just break up atp</h1>
        <button id="btn-exhausted-home" class="question-exhausted__home" type="button">Back to home</button>
      </main>
    `;
    document.getElementById("btn-exhausted-home").addEventListener("click", () => leaveRoomToHome());
    return;
  }

  client.renderedView = `complete-${roundKey}`;
  appEl.innerHTML = `
    <main class="screen screen--complete">
      ${renderBrand("sub", true)}
      <div class="complete-hero">
        <svg class="complete-heart" aria-hidden="true" viewBox="0 0 24 24">
          <path d="M12 21C5 16 2 12.5 2 8.5C2 5.4 4.4 3 7.3 3C9.3 3 11.1 4.1 12 5.8C12.9 4.1 14.7 3 16.7 3C19.6 3 22 5.4 22 8.5C22 12.5 19 16 12 21Z" fill="#F7A8C7" stroke="#B0245F" stroke-width="1"></path>
        </svg>
        <h2 class="complete-title">
          ${
            metInMiddle
              ? `${escapeHtml(p1Name)} and ${escapeHtml(p2Name)} met in ${totalQ} questions!`
              : `${escapeHtml(p1Name)} and ${escapeHtml(p2Name)} reached Stage ${room.step || 0} of ${MIDDLE_INDEX}!`
          }
        </h2>
        <div>Scroll down to see your answers</div>
      </div>

      <div class="summary-grid">
        <div class="summary-card">
          <h3>Agreed (${agreed.length})</h3>
          ${agreed
            .map(
              (q) =>
                `<div class="summary-row-agreed"><span>${escapeHtml(q.text)}</span><strong>${escapeHtml(q.p1Answer)}</strong></div>`
            )
            .join("")}
        </div>
        <div class="summary-card summary-card--disagreed">
          <h3>Disagreed (${disagreed.length})</h3>
          ${disagreed
            .map(
              (q) =>
                `<div class="summary-row-disagreed"><span>${escapeHtml(q.text)}</span><strong>${escapeHtml(p1Name)}: ${escapeHtml(q.p1Answer)} · ${escapeHtml(p2Name)}: ${escapeHtml(q.p2Answer)}</strong></div>`
            )
            .join("")}
        </div>
      </div>

      ${
        metInMiddle
          ? `
            <div class="optin-block">
              <h3>Add your score to the scoreboard?</h3>
              <div class="optin-controls">
                <button id="btn-sb-yes" class="btn-choice" type="button" aria-pressed="${client.scoreChoice === "yes"}">Yes</button>
                <button id="btn-sb-no" class="btn-choice" type="button" aria-pressed="${client.scoreChoice === "no"}">No</button>
                <button id="btn-sb-confirm" class="btn-confirm ${client.scoreChoice || client.scoreSent ? "is-ready" : ""}" type="button" ${client.scoreChoice && !client.scoreSent ? "" : "disabled"}>
                  ${client.scoreSent ? "Confirmed! ✓" : "Confirm"}
                </button>
              </div>
              <button id="btn-sb-undo" class="btn-undo" type="button" ${client.scoreSent ? "" : "hidden"}>Undo — I need to ask my partner</button>
              <p id="scoreboard-optin-status" class="scoreboard-optin-status" aria-live="polite">${client.scoreSent ? "Your score is on the scoreboard. You can undo this if you confirmed by mistake." : "Only confirm when both partners agree to share the score."}</p>
            </div>
          `
          : ""
      }

      <div class="scoreboard-box">
        <h3>Scoreboard</h3>
        <div id="scoreboard-list" class="scoreboard-list">
          ${buildScoreboardRowsHtml(room)}
        </div>
      </div>

      <div class="complete-actions">
        <button id="btn-play-again" class="btn-play-again" type="button">Play again</button>
        <button id="btn-home" class="btn-home-outline" type="button">Home</button>
      </div>
    </main>
  `;

  if (metInMiddle) {
    document.getElementById("btn-sb-yes").addEventListener("click", () => {
      if (client.scoreSent) return;
      client.scoreChoice = "yes";
      renderCompletionOptInOnly();
    });
    document.getElementById("btn-sb-no").addEventListener("click", () => {
      if (client.scoreSent) return;
      client.scoreChoice = "no";
      renderCompletionOptInOnly();
    });
    document.getElementById("btn-sb-confirm").addEventListener("click", () => {
      submitScoreboardChoice();
    });
    document.getElementById("btn-sb-undo").addEventListener("click", () => {
      undoScoreboardChoice();
    });
  }

  document.getElementById("btn-brand-home").addEventListener("click", () => {
    leaveRoomToHome();
  });
  document.getElementById("btn-play-again").addEventListener("click", () => {
    playAgain();
  });
  document.getElementById("btn-home").addEventListener("click", () => {
    leaveRoomToHome();
  });
}

function render() {
  const room = client.room;
  if (!room) {
    if (client.renderedView !== "home") renderHome();
    return;
  }

  switch (room.status) {
    case "waiting":
      renderRoom(room);
      break;
    case "info":
      renderInfo(room);
      break;
    case "playing":
      renderQuestion(room);
      break;
    case "reveal":
      renderReveal(room);
      break;
    case "complete":
      renderCompletion(room);
      break;
    default:
      renderRoom(room);
  }
}

// --- Boot & session restore ---
async function boot() {
  const saved = loadSession();
  const urlRoom = new URLSearchParams(window.location.search).get("room")?.toUpperCase();

  if (db && saved && saved.roomCode && (!urlRoom || urlRoom === saved.roomCode)) {
    try {
      const snap = await get(ref(db, `rooms/${saved.roomCode}`));
      if (snap.exists()) {
        const data = snap.val();
        if (data.players?.[saved.slot]?.id === saved.playerId) {
          client.roomCode = saved.roomCode;
          client.slot = saved.slot;
          client.playerId = saved.playerId;
          client.room = data;
          subscribeToRoom(saved.roomCode);
          render();
          return;
        }
      }
    } catch {
      // fall through to Home
    }
    clearSession();
  }

  render();
}

boot();
