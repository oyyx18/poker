const TOKEN_KEY = "lan_holdem_token";

let state = null;
let token = localStorage.getItem(TOKEN_KEY) || "";
let events = null;
let fallbackTimer = null;
let notice = "";
let raiseDraftKey = "";
let raiseDraftValue = null;

const app = document.querySelector("#app");

window.addEventListener("resize", () => requestAnimationFrame(fitTableStage));

init();

async function init() {
  render();
  if (token) {
    try {
      const result = await request(`/api/state?token=${encodeURIComponent(token)}`);
      state = result.state;
      if (!state.me) {
        token = "";
        localStorage.removeItem(TOKEN_KEY);
      } else {
        connectEvents();
      }
    } catch (error) {
      showNotice(error.message);
    }
  }
  render();
}

function connectEvents() {
  if (!token || events) return;
  events = new EventSource(`/events?token=${encodeURIComponent(token)}`);
  events.addEventListener("state", (event) => {
    state = JSON.parse(event.data);
    render();
  });
  events.onerror = () => {
    startFallbackPolling();
  };
}

function startFallbackPolling() {
  if (fallbackTimer || !token) return;
  fallbackTimer = setInterval(async () => {
    try {
      const result = await request(`/api/state?token=${encodeURIComponent(token)}`);
      state = result.state;
      render();
    } catch {
      // Keep polling quietly; the next successful response will refresh the table.
    }
  }, 2500);
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "请求失败");
  }
  return data;
}

async function post(url, body = {}) {
  return request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, token })
  });
}

function render() {
  const joined = Boolean(state && state.me);
  app.innerHTML = `
    <main class="shell">
      ${renderHeader(joined)}
      <section class="layout">
        <div class="table-wrap">
          ${renderTable()}
          ${renderActionPanel()}
        </div>
        <aside class="side-panel">
          ${renderRoomPanel()}
          ${renderHistoryPanel()}
          ${renderLogPanel()}
        </aside>
      </section>
    </main>
    ${joined ? "" : renderJoinModal()}
    ${notice ? `<div class="toast">${escapeHtml(notice)}</div>` : ""}
  `;
  syncRaiseInputs();
  fitTableStage();
}

function renderHeader(joined) {
  const room = state?.room;
  return `
    <header class="topbar">
      <div>
        <h1>局域网德州扑克</h1>
        <div class="subtle">${room ? `第 ${room.handNo} 手牌 · ${escapeHtml(room.statusLabel)}` : "等待进入房间"}</div>
      </div>
      <div class="top-actions">
        ${joined ? `<span class="pill">${escapeHtml(state.me.nickname)}</span>` : ""}
        ${joined ? `<button class="ghost-btn" data-action="copy-url">复制桌子地址</button>` : ""}
        ${joined ? `<button class="ghost-btn" data-action="rename">改昵称</button>` : ""}
      </div>
    </header>
  `;
}

function renderTable() {
  const seats = state?.seats || Array(9).fill(null);
  const board = state?.room?.board || [];
  const pot = state?.room?.pot || 0;
  return `
    <div class="poker-table">
      <div class="table-stage" id="tableStage">
      <div class="felt">
        <div class="table-meta">
          <span>底池</span>
          <strong>${pot}</strong>
        </div>
        <div class="board">
          ${[0, 1, 2, 3, 4].map((index) => renderCard(board[index])).join("")}
        </div>
        ${renderWinners()}
      </div>
      ${seats.map((seat, index) => renderSeat(seat, index)).join("")}
      </div>
    </div>
  `;
}

function renderSeat(seat, index) {
  const me = state?.me;
  const activeClass = seat?.isAction ? " is-action" : "";
  const mineClass = seat?.id === me?.id ? " is-mine" : "";
  if (!seat) {
    const canSit = Boolean(me && me.seat !== index);
    return `
      <div class="seat seat-${index}">
        <div class="empty-seat">
          <span>${index + 1} 号位</span>
          ${canSit ? `<button data-action="sit" data-seat="${index}">入座</button>` : ""}
        </div>
      </div>
    `;
  }

  return `
    <div class="seat seat-${index}${activeClass}${mineClass}">
      <div class="seat-card">
        <div class="seat-head">
          <strong title="${escapeHtml(seat.nickname)}">${escapeHtml(seat.nickname)}</strong>
          <span class="${seat.connected ? "online" : "offline"}"></span>
        </div>
        <div class="badges">
          ${seat.isHost ? `<span>房主</span>` : ""}
          ${seat.isDealer ? `<span>D</span>` : ""}
          ${seat.isSmallBlind ? `<span>SB</span>` : ""}
          ${seat.isBigBlind ? `<span>BB</span>` : ""}
          ${seat.allIn ? `<span>ALL-IN</span>` : ""}
          ${seat.folded ? `<span>弃牌</span>` : ""}
        </div>
        <div class="mini-cards">${seat.cards.map((card) => renderCard(card, true)).join("")}</div>
        <div class="seat-stats">
          <span>筹码 ${seat.stack}</span>
          <span>下注 ${seat.currentBet}</span>
        </div>
        <div class="last-action">${escapeHtml(seat.lastAction || "")}</div>
        ${renderSeatButtons(seat)}
      </div>
    </div>
  `;
}

function renderSeatButtons(seat) {
  const me = state?.me;
  const editable = me?.isHost && !isActiveHand();
  const mine = seat.id === me?.id;
  if (!editable && !(mine && !isActiveHand())) return "";
  return `
    <div class="seat-tools">
      ${editable ? `<button class="mini-btn" data-action="set-stack" data-player-id="${seat.id}" data-stack="${seat.stack}">调筹码</button>` : ""}
      ${mine && !isActiveHand() ? `<button class="mini-btn" data-action="leave-seat">离座</button>` : ""}
    </div>
  `;
}

function renderCard(card, mini = false) {
  const size = mini ? " mini" : "";
  if (!card) return `<div class="card placeholder${size}"></div>`;
  if (card === "BACK") return `<div class="card back${size}">◆</div>`;
  const rank = card[0];
  const suit = card[1];
  const suitLabel = { S: "♠", H: "♥", D: "♦", C: "♣" }[suit] || suit;
  const color = suit === "H" || suit === "D" ? " red" : " black";
  return `<div class="card${size}${color}"><span>${rank}</span><span>${suitLabel}</span></div>`;
}

function renderWinners() {
  const winners = state?.room?.winners || [];
  if (!winners.length) return "";
  return `
    <div class="winner-strip">
      ${winners.map((winner) => `<span>${escapeHtml(winner.nickname)} +${winner.amount} ${escapeHtml(winner.handName)}</span>`).join("")}
    </div>
  `;
}

function renderActionPanel() {
  const legal = state?.me?.legalActions;
  if (!state?.me) {
    return `<div class="action-panel muted">输入昵称后加入牌桌</div>`;
  }
  if (!state.me.canAct || !legal) {
    const actionSeat = state.room.actionSeat;
    const current = actionSeat !== null ? state.seats[actionSeat]?.nickname : "";
    return `<div class="action-panel muted">${current ? `等待 ${escapeHtml(current)} 行动` : "等待下一步"}</div>`;
  }

  const canNormalRaise = legal.canRaise && legal.maxRaiseTo >= legal.minRaiseTo;
  const raiseAmount = canNormalRaise ? getRaiseAmount(legal) : legal.minRaiseTo;
  const raiseLabel = legal.currentBet === 0 ? "下注" : "加注";
  return `
    <div class="action-panel active">
      <div class="action-info">
        <strong>轮到你行动</strong>
        <span>需跟注 ${legal.toCall} · 当前下注 ${legal.currentBet}</span>
      </div>
      <div class="buttons">
        <button class="danger" data-action="player-action" data-player-action="fold">弃牌</button>
        ${
          legal.canCheck
            ? `<button data-action="player-action" data-player-action="check">过牌</button>`
            : `<button data-action="player-action" data-player-action="call">跟注 ${legal.callAmount}</button>`
        }
        <button data-action="player-action" data-player-action="all-in">全下 ${legal.maxRaiseTo}</button>
      </div>
      ${
        canNormalRaise
          ? `
            <div class="raise-row">
              <input id="raiseRange" type="range" min="${legal.minRaiseTo}" max="${legal.maxRaiseTo}" value="${raiseAmount}" step="1" />
              <input id="raiseAmount" type="number" min="${legal.minRaiseTo}" max="${legal.maxRaiseTo}" value="${raiseAmount}" step="1" />
              <button class="primary" data-action="player-action" data-player-action="raise">${raiseLabel}</button>
            </div>
          `
          : ""
      }
    </div>
  `;
}

function renderRoomPanel() {
  const room = state?.room;
  const me = state?.me;
  if (!room || !me) {
    return `<section class="panel"><h2>房间</h2><p class="subtle">尚未加入</p></section>`;
  }
  const editable = me.isHost && !isActiveHand();
  return `
    <section class="panel">
      <div class="panel-title">
        <h2>房间</h2>
        <span>${room.seatedCount}/9 人</span>
      </div>
      <form class="config-form" data-form="config">
        <label>
          <span>初始筹码</span>
          <input name="startingStack" type="number" min="100" value="${room.config.startingStack}" ${editable ? "" : "disabled"} />
        </label>
        <label>
          <span>小盲</span>
          <input name="smallBlind" type="number" min="1" value="${room.config.smallBlind}" ${editable ? "" : "disabled"} />
        </label>
        <label>
          <span>大盲</span>
          <input name="bigBlind" type="number" min="1" value="${room.config.bigBlind}" ${editable ? "" : "disabled"} />
        </label>
        ${editable ? `<button class="ghost-btn" type="submit">保存配置</button>` : ""}
      </form>
      <div class="room-actions">
        ${me.isHost && !isActiveHand() ? `<button class="primary wide" data-action="start-hand">开始下一手</button>` : ""}
      </div>
    </section>
  `;
}

function renderHistoryPanel() {
  const history = state?.handHistory || [];
  return `
    <section class="panel history">
      <div class="panel-title">
        <h2>历史</h2>
        <span>${history.length}</span>
      </div>
      <div class="history-list">
        ${
          history.length
            ? history
                .map(
                  (hand) => `
                    <div class="history-item">
                      <strong>#${hand.handNo} · 底池 ${hand.pot}</strong>
                      <span>${hand.winners.map((winner) => `${escapeHtml(winner.nickname)} +${winner.amount}`).join("，")}</span>
                    </div>
                  `
                )
                .join("")
            : `<p class="subtle">暂无历史手牌</p>`
        }
      </div>
    </section>
  `;
}

function renderLogPanel() {
  const logs = state?.logs || [];
  return `
    <section class="panel logs">
      <div class="panel-title">
        <h2>日志</h2>
        <span>${logs.length}</span>
      </div>
      <div class="log-list">
        ${
          logs.length
            ? logs.map((log) => `<div><time>${formatTime(log.at)}</time><span>${escapeHtml(log.message)}</span></div>`).join("")
            : `<p class="subtle">暂无日志</p>`
        }
      </div>
    </section>
  `;
}

function renderJoinModal() {
  return `
    <div class="join-screen">
      <form class="join-box" data-form="join">
        <h2>进入牌桌</h2>
        <label>
          <span>昵称</span>
          <input name="nickname" maxlength="20" autocomplete="off" autofocus />
        </label>
        <button class="primary wide" type="submit">加入房间</button>
      </form>
    </div>
  `;
}

document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();

  try {
    if (form.dataset.form === "join") {
      const nickname = new FormData(form).get("nickname");
      const result = await post("/api/join", { nickname });
      token = result.token;
      localStorage.setItem(TOKEN_KEY, token);
      state = result.state;
      connectEvents();
      render();
    }

    if (form.dataset.form === "config") {
      const data = new FormData(form);
      const result = await post("/api/config", {
        config: {
          startingStack: Number(data.get("startingStack")),
          smallBlind: Number(data.get("smallBlind")),
          bigBlind: Number(data.get("bigBlind"))
        }
      });
      state = result.state;
      render();
    }
  } catch (error) {
    showNotice(error.message);
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;

  try {
    if (action === "sit") {
      const result = await post("/api/seat", { seat: Number(button.dataset.seat) });
      state = result.state;
      render();
    }

    if (action === "leave-seat") {
      const result = await post("/api/leave-seat");
      state = result.state;
      render();
    }

    if (action === "start-hand") {
      const result = await post("/api/start-hand");
      state = result.state;
      render();
    }

    if (action === "player-action") {
      const playerAction = button.dataset.playerAction;
      const amountInput = document.querySelector("#raiseAmount");
      const amount = playerAction === "raise" ? Number(amountInput?.value || 0) : undefined;
      const result = await post("/api/action", { action: playerAction, amount });
      state = result.state;
      render();
    }

    if (action === "set-stack") {
      const current = Number(button.dataset.stack || 0);
      const value = window.prompt("设置该玩家筹码", String(current));
      if (value === null) return;
      const result = await post("/api/set-stack", {
        playerId: button.dataset.playerId,
        stack: Number(value)
      });
      state = result.state;
      render();
    }

    if (action === "copy-url") {
      await navigator.clipboard.writeText(location.origin);
      showNotice("已复制桌子地址");
    }

    if (action === "rename") {
      const value = window.prompt("输入新昵称", state?.me?.nickname || "");
      if (value === null) return;
      const result = await post("/api/join", { nickname: value });
      state = result.state;
      render();
    }
  } catch (error) {
    showNotice(error.message);
  }
});

function syncRaiseInputs() {
  const range = document.querySelector("#raiseRange");
  const amount = document.querySelector("#raiseAmount");
  if (!range || !amount) return;
  range.addEventListener("input", () => {
    raiseDraftValue = Number(range.value);
    amount.value = range.value;
  });
  amount.addEventListener("input", () => {
    const value = Number(amount.value);
    if (!Number.isFinite(value)) return;
    raiseDraftValue = value;
    range.value = String(clampNumber(value, Number(range.min), Number(range.max)));
  });
  amount.addEventListener("blur", () => {
    const value = clampNumber(Number(amount.value), Number(amount.min), Number(amount.max));
    raiseDraftValue = value;
    amount.value = String(value);
    range.value = String(value);
  });
}

function getRaiseAmount(legal) {
  const key = [
    state?.room?.handNo,
    state?.room?.status,
    state?.me?.id,
    legal.currentBet,
    legal.playerBet,
    legal.minRaiseTo,
    legal.maxRaiseTo
  ].join(":");
  if (raiseDraftKey !== key) {
    raiseDraftKey = key;
    raiseDraftValue = legal.minRaiseTo;
  }
  raiseDraftValue = clampNumber(Number(raiseDraftValue), legal.minRaiseTo, legal.maxRaiseTo);
  return raiseDraftValue;
}

function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function fitTableStage() {
  const table = document.querySelector(".poker-table");
  const stage = document.querySelector("#tableStage");
  if (!table || !stage) return;
  const scale = Math.min(table.clientWidth / 1040, table.clientHeight / 680, 1);
  stage.style.setProperty("--table-scale", String(Math.max(0.1, scale)));
}

function showNotice(message) {
  notice = message;
  render();
  setTimeout(() => {
    notice = "";
    render();
  }, 2400);
}

function isActiveHand() {
  return ["preflop", "flop", "turn", "river"].includes(state?.room?.status);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
