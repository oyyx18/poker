const TOKEN_KEY = "lan_holdem_token";

let state = null;
let token = localStorage.getItem(TOKEN_KEY) || "";
let events = null;
let fallbackTimer = null;
let notice = "";
let raiseDraftKey = "";
let raiseDraftValue = null;
let chatDraft = "";
let serverClockOffset = 0;
let celebration = null;
let celebrationTimer = null;
let lastCelebrationKey = "";
let unreadChatCount = 0;
let chatStickToBottom = true;
let shouldFocusChat = false;
let sidePanelOpen = false;
let bottomPanelOpen = false;
let lastCanAct = false;

const app = document.querySelector("#app");

window.addEventListener("resize", () => requestAnimationFrame(fitTableStage));
setInterval(updateLiveTimers, 250);

init();

async function init() {
  render();
  if (token) {
    try {
      const result = await request(`/api/state?token=${encodeURIComponent(token)}`);
      setState(result.state);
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
    setState(JSON.parse(event.data));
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
      setState(result.state);
      render();
    } catch {
      // Keep polling quietly; the next successful response will refresh the table.
    }
  }, 2500);
}

function setState(nextState) {
  const previousState = state;
  const wasChatNearBottom = isChatNearBottom();
  const previousLastChatId = latestChatId(state);
  state = nextState;
  const serverNowMs = Date.parse(state?.serverNow || "");
  if (Number.isFinite(serverNowMs)) {
    serverClockOffset = serverNowMs - Date.now();
  }
  updateChatArrival(previousState, nextState, wasChatNearBottom, previousLastChatId);
  maybeStartWinCelebration(previousState, nextState);
  const canAct = Boolean(nextState?.me?.canAct);
  if (canAct && !lastCanAct) {
    bottomPanelOpen = true;
  }
  lastCanAct = canAct;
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
  const viewState = captureRenderState();
  const joined = Boolean(state && state.me);
  app.innerHTML = `
    <main class="shell${sidePanelOpen ? " side-open" : ""}${bottomPanelOpen ? " bottom-open" : ""}">
      ${renderHeader(joined)}
      <div class="table-wrap">
        ${renderTable()}
      </div>
      <aside class="side-panel" aria-label="信息侧栏">
        <button class="drawer-handle side-handle" data-action="toggle-side-panel" aria-expanded="${sidePanelOpen}" aria-label="${sidePanelOpen ? "收起信息侧栏" : "展开信息侧栏"}" title="${sidePanelOpen ? "收起信息侧栏" : "展开信息侧栏"}">
          ${sidePanelOpen ? "&rsaquo;" : "&lsaquo;"}
        </button>
        <div class="side-panel-scroll">
          ${renderRoomPanel()}
          ${renderChatPanel()}
          ${renderHistoryPanel()}
          ${renderLogPanel()}
        </div>
      </aside>
      <section class="bottom-panel" aria-label="操作底栏">
        <button class="drawer-handle bottom-handle" data-action="toggle-bottom-panel" aria-expanded="${bottomPanelOpen}" aria-label="${bottomPanelOpen ? "收起操作底栏" : "展开操作底栏"}" title="${bottomPanelOpen ? "收起操作底栏" : "展开操作底栏"}">
          ${bottomPanelOpen ? "&#8964;" : "&#8963;"}
        </button>
        <div class="bottom-panel-body">
          ${renderActionPanel()}
        </div>
      </section>
    </main>
    ${joined ? "" : renderJoinModal()}
    ${notice ? `<div class="toast">${escapeHtml(notice)}</div>` : ""}
  `;
  syncRaiseInputs();
  fitTableStage();
  afterRender(viewState);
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
      ${renderCelebration()}
    </div>
  `;
}

function renderSeat(seat, index) {
  const me = state?.me;
  const activeClass = seat?.isAction ? " is-action" : "";
  const mineClass = seat?.id === me?.id ? " is-mine" : "";
  const fireClass = seat?.fireLevel ? ` streak-fire-${seat.fireLevel}` : "";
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
    <div class="seat seat-${index}${activeClass}${mineClass}${fireClass}">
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
          ${seat.pendingRemoval ? `<span>已踢</span>` : ""}
          ${seat.winStreak > 1 ? `<span class="streak-badge fire-level-${seat.fireLevel}">连胜 ${seat.winStreak}</span>` : ""}
        </div>
        ${seat.isAction ? renderActionCountdown("seat-timer") : ""}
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
  const editable = me?.isHost && canEditRoom();
  const mine = seat.id === me?.id;
  const canKickOffline = Boolean(me && !seat.connected && seat.id !== me.id && !seat.pendingRemoval);
  const canTransferHost = Boolean(me?.isHost && seat.connected && seat.id !== me.id);
  if (!editable && !(mine && canLeaveSeat()) && !canKickOffline && !canTransferHost) return "";
  return `
    <div class="seat-tools">
      ${editable ? `<button class="mini-btn" data-action="set-stack" data-player-id="${seat.id}" data-stack="${seat.stack}">调筹码</button>` : ""}
      ${canTransferHost ? `<button class="mini-btn" data-action="transfer-host" data-player-id="${seat.id}" data-player-name="${escapeHtml(seat.nickname)}">给房主</button>` : ""}
      ${mine && canLeaveSeat() ? `<button class="mini-btn" data-action="leave-seat">离座</button>` : ""}
      ${canKickOffline ? `<button class="mini-btn danger-mini" data-action="kick-player" data-player-id="${seat.id}" data-player-name="${escapeHtml(seat.nickname)}">踢出</button>` : ""}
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
      ${winners
        .map((winner) => {
          const streak = winner.winStreak > 1 ? ` · 连胜 ${winner.winStreak}` : "";
          return `<span>${escapeHtml(winner.nickname)} +${winner.amount} ${escapeHtml(winner.handName)}${streak}</span>`;
        })
        .join("")}
    </div>
  `;
}

function renderCelebration() {
  if (!celebration) return "";
  const title = celebration.winners.map((winner) => winner.nickname).join("、");
  return `
    <div class="win-celebration" aria-hidden="true">
      <div class="win-particles">
        ${celebration.particles
          .map(
            (particle) => `
              <i style="--x:${particle.x}px; --y:${particle.y}px; --r:${particle.rotate}deg; --s:${particle.scale}; --d:${particle.delay}ms; --c:${particle.color};"></i>
            `
          )
          .join("")}
      </div>
      <div class="win-callout">
        <strong>${escapeHtml(title)}</strong>
        <span>赢下本手</span>
      </div>
    </div>
  `;
}

function renderActionPanel() {
  const legal = state?.me?.legalActions;
  if (!state?.me) {
    return `<div class="action-panel muted">输入昵称后加入牌桌</div>`;
  }
  if (state.room?.status === "paused") {
    const reason = state.room.pause?.reason || "牌局已暂停";
    return `
      <div class="action-panel muted split paused-panel">
        <span>${escapeHtml(reason)}</span>
        ${state.me.isHost ? `<button class="primary" data-action="resume-room">继续</button>` : ""}
      </div>
    `;
  }
  if (!state.me.canAct || !legal) {
    const nextHandCountdown = renderNextHandCountdown();
    if (nextHandCountdown) {
      return `
        <div class="action-panel muted split">
          <span>下一手自动开始</span>
          ${nextHandCountdown}
          ${state.me.isHost ? `<button class="ghost-btn" data-action="next-hand-mode" data-mode="manual">改手动</button>` : ""}
        </div>
      `;
    }
    const actionSeat = state.room.actionSeat;
    const current = actionSeat !== null ? state.seats[actionSeat]?.nickname : "";
    const waitingText =
      state.room.status === "handComplete"
        ? "本手结束，等待下一手"
        : state.room.status === "waiting"
          ? "等待开局"
          : current
            ? `等待 ${escapeHtml(current)} 行动`
            : "等待下一步";
    return `<div class="action-panel muted split"><span>${waitingText}</span>${renderActionCountdown("timer-pill")}</div>`;
  }

  const canNormalRaise = legal.canRaise && legal.maxRaiseTo >= legal.minRaiseTo;
  const raiseAmount = canNormalRaise ? getRaiseAmount(legal) : legal.minRaiseTo;
  const raiseLabel = legal.currentBet === 0 ? "下注" : "加注";
  return `
    <div class="action-panel active">
      <div class="action-info">
        <div>
          <strong>轮到你行动</strong>
          <span>需跟注 ${legal.toCall} · 当前下注 ${legal.currentBet}</span>
        </div>
        ${renderActionCountdown("timer-pill strong")}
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

function renderActionCountdown(className) {
  const deadline = state?.room?.actionDeadlineAt;
  if (!deadline) return "";
  const total = Number(state?.room?.config?.actionTimeout || 0);
  return `
    <span class="${className}" data-countdown="action" data-deadline="${escapeHtml(deadline)}" data-total="${total}">
      <span data-countdown-text>--</span>
      ${className.includes("seat-timer") ? `<i><b data-timer-bar></b></i>` : ""}
    </span>
  `;
}

function renderNextHandCountdown() {
  const deadline = state?.room?.nextHandAt;
  if (!deadline || state?.room?.status !== "handComplete") return "";
  return `
    <span class="timer-pill strong" data-countdown="next-hand" data-deadline="${escapeHtml(deadline)}" data-total="3">
      <span data-countdown-text>--</span>
    </span>
  `;
}

function renderRoomPanel() {
  const room = state?.room;
  const me = state?.me;
  if (!room || !me) {
    return `<section class="panel"><h2>房间</h2><p class="subtle">尚未加入</p></section>`;
  }
  const editable = me.isHost && canEditRoom();
  const canStart = me.isHost && canStartHand();
  const canPause = me.isHost && canPauseRoom();
  const canResume = me.isHost && room.status === "paused";
  const nextModeLabel = room.nextHandMode === "auto" ? "自动 3s" : "手动";
  const nextModeTarget = room.nextHandMode === "auto" ? "manual" : "auto";
  const startLabel = room.handNo > 0 ? "开始下一手" : "开始第一手";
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
        <label>
          <span>行动限时</span>
          <input name="actionTimeout" type="number" min="3" max="300" value="${room.config.actionTimeout}" ${editable ? "" : "disabled"} />
        </label>
        ${editable ? `<button class="ghost-btn" type="submit">保存配置</button>` : ""}
      </form>
      <div class="room-actions stacked">
        ${canStart ? `<button class="primary wide" data-action="start-hand">${startLabel}</button>` : ""}
        ${
          me.isHost
            ? `<button class="ghost-btn wide" data-action="next-hand-mode" data-mode="${nextModeTarget}">下一手：${nextModeLabel}</button>`
            : `<span class="subtle">下一手：${nextModeLabel}</span>`
        }
        ${canPause ? `<button class="ghost-btn wide" data-action="pause-room">暂停</button>` : ""}
        ${canResume ? `<button class="primary wide" data-action="resume-room">继续</button>` : ""}
        ${me.isHost ? `<button class="ghost-btn danger-outline wide" data-action="restart-game">重开一局</button>` : ""}
      </div>
      ${me.isHost ? renderHostTransferControl() : ""}
    </section>
  `;
}

function renderHostTransferControl() {
  const candidates = (state?.players || []).filter((player) => player.connected && player.id !== state?.me?.id);
  return `
    <form class="host-transfer" data-form="transfer-host">
      <label>
        <span>转让房主</span>
        <select name="playerId" ${candidates.length ? "" : "disabled"}>
          ${
            candidates.length
              ? candidates
                  .map(
                    (player) =>
                      `<option value="${escapeHtml(player.id)}">${escapeHtml(player.nickname)}${player.seat === null ? "（旁观）" : `（${player.seat + 1} 号位）`}</option>`
                  )
                  .join("")
              : `<option value="">暂无其他在线玩家</option>`
          }
        </select>
      </label>
      <button class="ghost-btn" type="submit" ${candidates.length ? "" : "disabled"}>转让</button>
    </form>
  `;
}

function renderChatPanel() {
  const messages = state?.chatMessages || [];
  const remaining = Math.max(0, 200 - chatDraft.length);
  if (!state?.me) {
    return `<section class="panel chat-panel"><h2>聊天</h2><p class="subtle">尚未加入</p></section>`;
  }
  return `
    <section class="panel chat-panel">
      <div class="panel-title">
        <h2>聊天</h2>
        <div class="chat-meta">
          ${unreadChatCount ? `<button class="chat-jump" data-action="chat-scroll-bottom">${unreadChatCount} 新</button>` : ""}
          <span>${messages.length}</span>
        </div>
      </div>
      <div class="chat-list" id="chatList">
        ${
          messages.length
            ? messages
                .map(
                  (item) => `
                    <div class="chat-message${item.playerId === state.me.id ? " mine" : ""}">
                      <div>
                        <strong>${escapeHtml(item.nickname)}</strong>
                        <time>${formatTime(item.at)}</time>
                      </div>
                      <p>${escapeHtml(item.message)}</p>
                    </div>
                  `
                )
                .join("")
            : `<p class="subtle">暂无聊天消息</p>`
        }
      </div>
      <form class="chat-form" data-form="chat">
        <textarea name="message" maxlength="200" autocomplete="off" placeholder="说点什么" rows="1" data-chat-input>${escapeHtml(chatDraft)}</textarea>
        <button class="primary" type="submit">发送</button>
        <span class="chat-counter" data-chat-counter>${remaining}</span>
      </form>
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
      setState(result.state);
      connectEvents();
      render();
    }

    if (form.dataset.form === "config") {
      const data = new FormData(form);
      const result = await post("/api/config", {
        config: {
          startingStack: Number(data.get("startingStack")),
          smallBlind: Number(data.get("smallBlind")),
          bigBlind: Number(data.get("bigBlind")),
          actionTimeout: Number(data.get("actionTimeout"))
        }
      });
      setState(result.state);
      render();
    }

    if (form.dataset.form === "transfer-host") {
      const playerId = String(new FormData(form).get("playerId") || "");
      if (!playerId) return;
      const result = await post("/api/transfer-host", { playerId });
      setState(result.state);
      render();
    }

    if (form.dataset.form === "chat") {
      const message = String(new FormData(form).get("message") || "").trim();
      if (!message) return;
      const result = await post("/api/chat", { message });
      chatDraft = "";
      shouldFocusChat = true;
      chatStickToBottom = true;
      setState(result.state);
      render();
    }
  } catch (error) {
    showNotice(error.message);
  }
});

document.addEventListener("input", (event) => {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement && target.name === "message" && target.closest('[data-form="chat"]')) {
    chatDraft = target.value;
    resizeChatInput(target);
    updateChatCounter(target.value.length);
  }
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLTextAreaElement) || !target.matches("[data-chat-input]")) return;
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  target.form?.requestSubmit();
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;

  try {
    if (action === "toggle-side-panel") {
      sidePanelOpen = !sidePanelOpen;
      render();
      return;
    }

    if (action === "toggle-bottom-panel") {
      bottomPanelOpen = !bottomPanelOpen;
      render();
      return;
    }

    if (action === "sit") {
      const result = await post("/api/seat", { seat: Number(button.dataset.seat) });
      setState(result.state);
      render();
    }

    if (action === "leave-seat") {
      const result = await post("/api/leave-seat");
      setState(result.state);
      render();
    }

    if (action === "start-hand") {
      const result = await post("/api/start-hand");
      setState(result.state);
      render();
    }

    if (action === "pause-room") {
      const result = await post("/api/pause");
      setState(result.state);
      render();
    }

    if (action === "resume-room") {
      const result = await post("/api/resume");
      setState(result.state);
      render();
    }

    if (action === "next-hand-mode") {
      const result = await post("/api/next-hand-mode", { mode: button.dataset.mode });
      setState(result.state);
      render();
    }

    if (action === "restart-game") {
      if (!window.confirm("确定重开一局？当前手牌、历史手牌和所有玩家筹码会重置。")) return;
      const result = await post("/api/restart-game");
      setState(result.state);
      render();
    }

    if (action === "kick-player") {
      const name = button.dataset.playerName || "该玩家";
      if (!window.confirm(`踢出离线玩家 ${name}？`)) return;
      const result = await post("/api/kick", { playerId: button.dataset.playerId });
      setState(result.state);
      render();
    }

    if (action === "transfer-host") {
      const name = button.dataset.playerName || "该玩家";
      if (!window.confirm(`将房主转让给 ${name}？`)) return;
      const result = await post("/api/transfer-host", { playerId: button.dataset.playerId });
      setState(result.state);
      render();
    }

    if (action === "player-action") {
      const playerAction = button.dataset.playerAction;
      const amountInput = document.querySelector("#raiseAmount");
      const amount = playerAction === "raise" ? Number(amountInput?.value || 0) : undefined;
      const result = await post("/api/action", { action: playerAction, amount });
      setState(result.state);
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
      setState(result.state);
      render();
    }

    if (action === "chat-scroll-bottom") {
      unreadChatCount = 0;
      chatStickToBottom = true;
      scrollChatToBottom();
      render();
    }

    if (action === "rename") {
      const value = window.prompt("输入新昵称", state?.me?.nickname || "");
      if (value === null) return;
      const result = await post("/api/join", { nickname: value });
      setState(result.state);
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

function afterRender(viewState = {}) {
  updateLiveTimers();
  syncChatInput();
  requestAnimationFrame(() => {
    const chatList = document.querySelector("#chatList");
    if (chatList) {
      if (chatStickToBottom || viewState.chatNearBottom) {
        scrollChatToBottom(chatList);
      } else if (Number.isFinite(viewState.chatScrollTop)) {
        chatList.scrollTop = viewState.chatScrollTop;
      }
    }
    restoreChatFocus(viewState);
    updateLiveTimers();
  });
}

function captureRenderState() {
  const chatList = document.querySelector("#chatList");
  const active = document.activeElement;
  const chatInput =
    active instanceof HTMLTextAreaElement && active.matches("[data-chat-input]") ? active : null;
  return {
    chatNearBottom: isChatNearBottom(chatList),
    chatScrollTop: chatList ? chatList.scrollTop : null,
    chatFocused: Boolean(chatInput),
    chatSelectionStart: chatInput?.selectionStart ?? null,
    chatSelectionEnd: chatInput?.selectionEnd ?? null
  };
}

function latestChatId(targetState) {
  return targetState?.chatMessages?.at(-1)?.id || "";
}

function updateChatArrival(previousState, nextState, wasNearBottom, previousLastChatId) {
  if (!previousState) {
    chatStickToBottom = true;
    unreadChatCount = 0;
    return;
  }

  const nextMessages = nextState?.chatMessages || [];
  const nextLast = nextMessages.at(-1);
  if (!nextLast || nextLast.id === previousLastChatId) {
    chatStickToBottom = wasNearBottom;
    if (wasNearBottom) unreadChatCount = 0;
    return;
  }

  const previousIds = new Set((previousState.chatMessages || []).map((item) => item.id));
  const newMessages = nextMessages.filter((item) => !previousIds.has(item.id));
  const ownMessage = newMessages.some((item) => item.playerId === nextState?.me?.id);
  if (wasNearBottom || ownMessage) {
    chatStickToBottom = true;
    unreadChatCount = 0;
  } else {
    chatStickToBottom = false;
    unreadChatCount += Math.max(1, newMessages.length);
  }
}

function maybeStartWinCelebration(previousState, nextState) {
  const winners = nextState?.room?.winners || [];
  if (nextState?.room?.status !== "handComplete" || winners.length === 0) return;
  if (!previousState || previousState.room?.status === "handComplete") return;

  const key = `${nextState.room.handNo}:${winners
    .map((winner) => `${winner.playerId}:${winner.amount}`)
    .join("|")}`;
  if (key === lastCelebrationKey) return;

  lastCelebrationKey = key;
  celebration = {
    key,
    winners,
    particles: createCelebrationParticles()
  };
  window.clearTimeout(celebrationTimer);
  celebrationTimer = window.setTimeout(() => {
    celebration = null;
    render();
  }, 2600);
}

function createCelebrationParticles() {
  const colors = ["#f6c85f", "#f56f6f", "#56c7ff", "#7be38b", "#ffffff"];
  return Array.from({ length: 54 }, () => ({
    x: Math.round((Math.random() - 0.5) * 560),
    y: Math.round((Math.random() - 0.72) * 360),
    rotate: Math.round(Math.random() * 360),
    scale: (0.72 + Math.random() * 0.9).toFixed(2),
    delay: Math.round(Math.random() * 260),
    color: colors[Math.floor(Math.random() * colors.length)]
  }));
}

function syncChatInput() {
  const input = document.querySelector("[data-chat-input]");
  if (!(input instanceof HTMLTextAreaElement)) return;
  resizeChatInput(input);
  updateChatCounter(input.value.length);
}

function resizeChatInput(input) {
  input.style.height = "auto";
  input.style.height = `${Math.min(96, Math.max(38, input.scrollHeight))}px`;
}

function updateChatCounter(length) {
  const counter = document.querySelector("[data-chat-counter]");
  if (counter) {
    counter.textContent = String(Math.max(0, 200 - length));
  }
}

function isChatNearBottom(list = document.querySelector("#chatList")) {
  if (!list) return true;
  return list.scrollHeight - list.scrollTop - list.clientHeight <= 36;
}

function scrollChatToBottom(list = document.querySelector("#chatList")) {
  if (!list) return;
  list.scrollTop = list.scrollHeight;
}

function restoreChatFocus(viewState) {
  if (!viewState.chatFocused && !shouldFocusChat) return;
  const input = document.querySelector("[data-chat-input]");
  if (!(input instanceof HTMLTextAreaElement)) return;
  input.focus();
  const length = input.value.length;
  const start = Number.isInteger(viewState.chatSelectionStart)
    ? clampNumber(viewState.chatSelectionStart, 0, length)
    : length;
  const end = Number.isInteger(viewState.chatSelectionEnd) ? clampNumber(viewState.chatSelectionEnd, 0, length) : start;
  input.setSelectionRange(start, end);
  shouldFocusChat = false;
}

function updateLiveTimers() {
  const currentMs = Date.now() + serverClockOffset;
  for (const element of document.querySelectorAll("[data-countdown]")) {
    const deadlineMs = Date.parse(element.dataset.deadline || "");
    if (!Number.isFinite(deadlineMs)) continue;

    const remainingMs = Math.max(0, deadlineMs - currentMs);
    const text = element.querySelector("[data-countdown-text]");
    if (text) {
      text.textContent = formatCountdown(remainingMs);
    }

    const totalMs = Number(element.dataset.total || 0) * 1000;
    const bar = element.querySelector("[data-timer-bar]");
    if (bar && totalMs > 0) {
      const ratio = Math.min(1, Math.max(0, remainingMs / totalMs));
      bar.style.transform = `scaleX(${ratio})`;
    }

    element.classList.toggle("is-low", remainingMs <= 5000);
  }
}

function formatCountdown(ms) {
  return `${Math.ceil(ms / 1000)}s`;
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
  const scale = Math.min(table.clientWidth / 1040, table.clientHeight / 680);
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

function canEditRoom() {
  return ["waiting", "handComplete"].includes(state?.room?.status);
}

function canStartHand() {
  return ["waiting", "handComplete"].includes(state?.room?.status);
}

function canLeaveSeat() {
  return ["waiting", "handComplete"].includes(state?.room?.status);
}

function canPauseRoom() {
  return ["preflop", "flop", "turn", "river", "handComplete"].includes(state?.room?.status);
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
