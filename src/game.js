const crypto = require("node:crypto");

const MAX_SEATS = 9;
const ACTIVE_STATUSES = new Set(["preflop", "flop", "turn", "river"]);
const PAUSED_STATUS = "paused";
const DEFAULT_ACTION_TIMEOUT_SECONDS = 30;
const MIN_ACTION_TIMEOUT_SECONDS = 3;
const MAX_ACTION_TIMEOUT_SECONDS = 300;
const AUTO_NEXT_HAND_DELAY_MS = 3000;
const HOST_REASSIGN_GRACE_MS = 15000;
const NEXT_HAND_MODES = new Set(["auto", "manual"]);
const RANK_VALUES = {
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14
};
const RANKS = Object.keys(RANK_VALUES);
const SUITS = ["S", "H", "D", "C"];

function createRoom() {
  return {
    id: "local-room",
    code: "LAN",
    status: "waiting",
    config: {
      maxSeats: MAX_SEATS,
      startingStack: 2000,
      smallBlind: 10,
      bigBlind: 20,
      actionTimeout: DEFAULT_ACTION_TIMEOUT_SECONDS
    },
    seats: Array(MAX_SEATS).fill(null),
    players: {},
    hostPlayerId: null,
    hostGraceOnDisconnect: false,
    hostReassignGraceUntil: null,
    handNo: 0,
    nextHandMode: "auto",
    dealerSeat: null,
    smallBlindSeat: null,
    bigBlindSeat: null,
    actionSeat: null,
    actionDeadlineAt: null,
    nextHandAt: null,
    currentBet: 0,
    minRaise: 20,
    board: [],
    deck: [],
    burnCards: [],
    showdown: false,
    lastPot: 0,
    pots: [],
    winners: [],
    logs: [],
    chatMessages: [],
    handHistory: [],
    pause: null,
    createdAt: now(),
    updatedAt: now()
  };
}

function normalizeRoom(input, options = {}) {
  const defaults = createRoom();
  const room = { ...defaults, ...(input || {}) };
  room.config = { ...defaults.config, ...(room.config || {}) };
  room.seats = Array.from({ length: MAX_SEATS }, (_, index) => room.seats?.[index] || null);
  room.players = room.players || {};
  room.hostPlayerId =
    room.hostPlayerId && room.players[room.hostPlayerId]
      ? room.hostPlayerId
      : Object.values(room.players).find((player) => player.isHost)?.id || null;
  room.hostGraceOnDisconnect = Boolean(room.hostGraceOnDisconnect);
  room.hostReassignGraceUntil = room.hostReassignGraceUntil || null;
  room.logs = room.logs || [];
  room.chatMessages = Array.isArray(room.chatMessages) ? room.chatMessages : [];
  room.handHistory = room.handHistory || [];
  room.board = room.board || [];
  room.deck = room.deck || [];
  room.burnCards = room.burnCards || [];
  room.pots = room.pots || [];
  room.winners = room.winners || [];
  room.minRaise = room.minRaise || room.config.bigBlind;
  room.actionDeadlineAt = room.actionDeadlineAt || null;
  room.nextHandAt = room.nextHandAt || null;
  room.nextHandMode = NEXT_HAND_MODES.has(room.nextHandMode) ? room.nextHandMode : "auto";
  room.pause = room.status === PAUSED_STATUS && room.pause && typeof room.pause === "object" ? room.pause : null;
  if (room.status === PAUSED_STATUS && !room.pause) {
    room.status = "waiting";
  }

  if (!Number.isInteger(room.config.actionTimeout)) {
    room.config.actionTimeout = DEFAULT_ACTION_TIMEOUT_SECONDS;
  }
  room.config.actionTimeout = clampNumber(
    room.config.actionTimeout,
    MIN_ACTION_TIMEOUT_SECONDS,
    MAX_ACTION_TIMEOUT_SECONDS
  );

  for (const player of Object.values(room.players)) {
    player.holeCards = player.holeCards || [];
    player.currentBet = player.currentBet || 0;
    player.totalBet = player.totalBet || 0;
    player.lastAction = player.lastAction || "";
    player.connected = options.resetConnections ? false : Boolean(player.connected);
    player.pendingRemoval = Boolean(player.pendingRemoval);
    player.winStreak = Number.isInteger(player.winStreak) && player.winStreak > 0 ? player.winStreak : 0;
    player.bestWinStreak =
      Number.isInteger(player.bestWinStreak) && player.bestWinStreak > 0 ? player.bestWinStreak : player.winStreak;
    player.hostDisconnectedAt = player.hostDisconnectedAt || null;
  }

  ensureHost(room, false);
  if (ACTIVE_STATUSES.has(room.status) && room.actionSeat !== null && !room.actionDeadlineAt) {
    setActionSeat(room, room.actionSeat);
  }
  if (!ACTIVE_STATUSES.has(room.status)) {
    room.actionDeadlineAt = null;
  }

  return room;
}

function joinRoom(room, nickname, existingToken) {
  const cleanName = cleanNickname(nickname);
  if (existingToken) {
    const existing = playerByToken(room, existingToken);
    if (existing) {
      existing.nickname = cleanName;
      existing.connected = true;
      existing.lastSeenAt = now();
      if (room.hostPlayerId === existing.id) {
        existing.hostDisconnectedAt = null;
      }
      ensureHost(room, true);
      addLog(room, `${existing.nickname} 重新连接`);
      return existing;
    }
  }

  const playerCount = Object.keys(room.players).length;
  const player = {
    id: `p_${crypto.randomUUID()}`,
    token: crypto.randomUUID(),
    nickname: cleanName,
    stack: room.config.startingStack,
    seat: null,
    isHost: playerCount === 0,
    hostDisconnectedAt: null,
    connected: true,
    lastSeenAt: now(),
    inHand: false,
    folded: false,
    allIn: false,
    acted: false,
    currentBet: 0,
    totalBet: 0,
    holeCards: [],
    lastAction: "",
    winStreak: 0,
    bestWinStreak: 0
  };
  room.players[player.id] = player;
  if (player.isHost) {
    room.hostPlayerId = player.id;
  }
  ensureHost(room, true);
  addLog(room, `${player.nickname} 加入房间`);
  return player;
}

function setConnected(room, token, connected) {
  const player = playerByToken(room, token);
  if (!player) return;
  player.connected = connected;
  player.lastSeenAt = now();
  if (room.hostPlayerId === player.id) {
    player.hostDisconnectedAt = connected ? null : now();
    room.hostReassignGraceUntil =
      !connected && room.hostGraceOnDisconnect
        ? new Date(Date.now() + HOST_REASSIGN_GRACE_MS).toISOString()
        : null;
  }
  ensureHost(room, true);
}

function updateConfig(room, token, config) {
  const host = requireHost(room, token);
  ensureConfigEditable(room);
  const startingStack = parseIntStrict(config.startingStack ?? room.config.startingStack, "初始筹码");
  const smallBlind = parseIntStrict(config.smallBlind ?? room.config.smallBlind, "小盲");
  const bigBlind = parseIntStrict(config.bigBlind ?? room.config.bigBlind, "大盲");
  const actionTimeout = parseIntStrict(config.actionTimeout ?? room.config.actionTimeout, "行动限时");

  if (startingStack < 100 || startingStack > 100000000) {
    throw new Error("初始筹码需要在 100 到 100000000 之间");
  }
  if (smallBlind < 1 || bigBlind < 1) {
    throw new Error("盲注必须大于 0");
  }
  if (smallBlind >= bigBlind) {
    throw new Error("小盲必须小于大盲");
  }
  if (bigBlind > startingStack) {
    throw new Error("大盲不能大于初始筹码");
  }
  if (actionTimeout < MIN_ACTION_TIMEOUT_SECONDS || actionTimeout > MAX_ACTION_TIMEOUT_SECONDS) {
    throw new Error(`行动限时需要在 ${MIN_ACTION_TIMEOUT_SECONDS} 到 ${MAX_ACTION_TIMEOUT_SECONDS} 秒之间`);
  }

  room.config.startingStack = startingStack;
  room.config.smallBlind = smallBlind;
  room.config.bigBlind = bigBlind;
  room.config.actionTimeout = actionTimeout;
  room.minRaise = bigBlind;
  addLog(room, `${host.nickname} 更新房间配置：${startingStack} 筹码 / ${smallBlind}-${bigBlind} 盲注 / ${actionTimeout} 秒行动`);
}

function seatPlayer(room, token, seat) {
  const player = requirePlayer(room, token);
  const seatIndex = parseSeat(seat);
  if (room.seats[seatIndex] && room.seats[seatIndex] !== player.id) {
    throw new Error("该座位已经有人");
  }
  if (player.seat !== null && player.seat !== seatIndex && player.inHand && isHandLocked(room)) {
    throw new Error("牌局进行中不能换座");
  }
  if (player.seat !== null && player.seat !== seatIndex) {
    room.seats[player.seat] = null;
  }
  room.seats[seatIndex] = player.id;
  player.seat = seatIndex;
  addLog(room, `${player.nickname} 坐到 ${seatIndex + 1} 号位`);
}

function leaveSeat(room, token) {
  const player = requirePlayer(room, token);
  if (player.seat === null) return;
  if (player.inHand && isHandLocked(room)) {
    throw new Error("牌局进行中不能离座");
  }
  room.seats[player.seat] = null;
  addLog(room, `${player.nickname} 离开座位`);
  player.seat = null;
}

function setPlayerStack(room, token, playerId, stack) {
  const host = requireHost(room, token);
  ensureConfigEditable(room);
  const target = room.players[playerId];
  if (!target) throw new Error("玩家不存在");
  const value = parseIntStrict(stack, "筹码");
  if (value < 0 || value > 100000000) {
    throw new Error("筹码需要在 0 到 100000000 之间");
  }
  target.stack = value;
  addLog(room, `${host.nickname} 将 ${target.nickname} 的筹码调整为 ${value}`);
}

function transferHost(room, token, playerId) {
  const host = requireHost(room, token);
  const target = room.players[playerId];
  if (!target) throw new Error("玩家不存在");
  if (target.id === host.id) throw new Error("不能转让给自己");
  if (!target.connected) throw new Error("只能转让给在线玩家");

  room.hostPlayerId = target.id;
  room.hostGraceOnDisconnect = true;
  room.hostReassignGraceUntil = null;
  target.hostDisconnectedAt = null;
  for (const player of Object.values(room.players)) {
    player.isHost = player.id === target.id;
  }
  addLog(room, `${host.nickname} 将房主转让给 ${target.nickname}`);
  return target;
}

function startHand(room, token) {
  const host = requireHost(room, token);
  beginHand(room, `${host.nickname} 发起开局`);
}

function pauseRoom(room, token) {
  const host = requireHost(room, token);
  pauseCurrentState(room, `${host.nickname} 暂停牌局`, {
    auto: false,
    byPlayerId: host.id,
    byNickname: host.nickname
  });
}

function resumeRoom(room, token) {
  const host = requireHost(room, token);
  resumePausedState(room, `${host.nickname} 继续牌局`);
}

function setNextHandMode(room, token, mode) {
  const host = requireHost(room, token);
  const nextMode = String(mode || "");
  if (!NEXT_HAND_MODES.has(nextMode)) {
    throw new Error("下一手模式不正确");
  }
  if (room.nextHandMode === nextMode) return;

  room.nextHandMode = nextMode;
  if (nextMode === "manual") {
    room.nextHandAt = null;
    if (room.pause?.status === "handComplete") {
      room.pause.nextHandRemainingMs = null;
    }
  } else if (room.status === "handComplete") {
    scheduleNextHand(room);
  } else if (room.pause?.status === "handComplete") {
    room.pause.nextHandRemainingMs = AUTO_NEXT_HAND_DELAY_MS;
  }
  addLog(room, `${host.nickname} 将下一手模式切换为${nextMode === "auto" ? "自动" : "手动"}`);
}

function restartGame(room, token) {
  const host = requireHost(room, token);
  resetHandState(room);
  room.status = "waiting";
  room.handNo = 0;
  room.dealerSeat = null;
  room.handHistory = [];
  room.pause = null;

  for (const player of Object.values(room.players)) {
    player.stack = room.config.startingStack;
    player.inHand = false;
    player.folded = false;
    player.allIn = false;
    player.acted = false;
    player.currentBet = 0;
    player.totalBet = 0;
    player.holeCards = [];
    player.lastAction = "";
    player.pendingRemoval = false;
    player.winStreak = 0;
    player.bestWinStreak = 0;
  }

  addLog(room, `${host.nickname} 重开一局`);
}

function kickOfflinePlayer(room, token, playerId) {
  const actor = requirePlayer(room, token);
  const target = room.players[playerId];
  if (!target) throw new Error("玩家不存在");
  if (target.connected) throw new Error("只能踢出不在线的玩家");

  if (target.inHand && isHandLocked(room)) {
    target.pendingRemoval = true;
    if (ACTIVE_STATUSES.has(room.status) && !target.folded && !target.allIn) {
      target.folded = true;
      target.acted = true;
      target.lastAction = "离线被踢出（弃牌）";
      addLog(room, `${actor.nickname} 踢出了离线玩家 ${target.nickname}，本手按弃牌处理`);
      settleAfterForcedFold(room, target.seat);
    } else {
      addLog(room, `${actor.nickname} 踢出了离线玩家 ${target.nickname}，本手结束后离座`);
    }
    return;
  }

  removePlayer(room, target);
  ensureHost(room, true);
  addLog(room, `${actor.nickname} 踢出了离线玩家 ${target.nickname}`);
}

function autoStartHand(room) {
  if (ACTIVE_STATUSES.has(room.status)) return false;
  if (room.nextHandMode !== "auto") return false;
  beginHand(room, "系统自动开局");
  return true;
}

function beginHand(room, startReason) {
  if (ACTIVE_STATUSES.has(room.status)) {
    throw new Error("当前手牌还没有结束");
  }
  if (room.status === PAUSED_STATUS) {
    throw new Error("牌局已暂停，请先继续");
  }

  purgePendingRemovedPlayers(room);

  const activeSeats = occupiedSeats(room).filter(({ player }) => player.stack > 0);
  if (activeSeats.length < 2) {
    throw new Error("至少需要 2 名有筹码的玩家入座");
  }

  room.handNo += 1;
  room.status = "preflop";
  room.board = [];
  room.deck = shuffle(createDeck());
  room.burnCards = [];
  room.showdown = false;
  room.lastPot = 0;
  room.pots = [];
  room.winners = [];
  room.currentBet = 0;
  room.minRaise = room.config.bigBlind;
  room.smallBlindSeat = null;
  room.bigBlindSeat = null;
  room.nextHandAt = null;
  room.pause = null;
  setActionSeat(room, null);

  for (const player of Object.values(room.players)) {
    player.inHand = player.seat !== null && player.stack > 0;
    player.folded = false;
    player.allIn = false;
    player.acted = false;
    player.currentBet = 0;
    player.totalBet = 0;
    player.holeCards = [];
    player.lastAction = "";
  }

  room.dealerSeat =
    room.dealerSeat === null
      ? activeSeats[0].seat
      : nextSeatAfter(room, room.dealerSeat, (player) => player.inHand);

  if (activeSeats.length === 2) {
    room.smallBlindSeat = room.dealerSeat;
    room.bigBlindSeat = nextSeatAfter(room, room.smallBlindSeat, (player) => player.inHand);
  } else {
    room.smallBlindSeat = nextSeatAfter(room, room.dealerSeat, (player) => player.inHand);
    room.bigBlindSeat = nextSeatAfter(room, room.smallBlindSeat, (player) => player.inHand);
  }

  dealHoleCards(room);
  addLog(room, `第 ${room.handNo} 手牌开始，${startReason}`);
  postBlind(room, room.smallBlindSeat, room.config.smallBlind, "小盲");
  postBlind(room, room.bigBlindSeat, room.config.bigBlind, "大盲");

  for (const player of handPlayers(room)) {
    player.acted = false;
  }

  setActionSeat(room, nextSeatAfter(room, room.bigBlindSeat, needsAction(room)));
  advanceIfNeeded(room, room.bigBlindSeat);
}

function applyAction(room, token, action, amount) {
  const player = requirePlayer(room, token);
  performAction(room, player, action, amount, false);
}

function applyTimeoutAction(room, currentMs = Date.now()) {
  if (!ACTIVE_STATUSES.has(room.status) || room.actionSeat === null || !room.actionDeadlineAt) {
    return false;
  }

  const deadlineMs = Date.parse(room.actionDeadlineAt);
  if (!Number.isFinite(deadlineMs) || deadlineMs > currentMs) {
    return false;
  }

  const player = playerAt(room, room.actionSeat);
  if (!player || !player.inHand || player.folded || player.allIn) {
    advanceIfNeeded(room, room.actionSeat);
    return true;
  }

  const legal = legalActionsFor(room, player);
  performAction(room, player, legal.canCheck ? "check" : "fold", undefined, true);
  return true;
}

function performAction(room, player, action, amount, timedOut) {
  if (!ACTIVE_STATUSES.has(room.status)) {
    throw new Error("当前没有进行中的手牌");
  }
  if (player.seat !== room.actionSeat) {
    throw new Error("还没有轮到你行动");
  }
  if (!player.inHand || player.folded || player.allIn) {
    throw new Error("当前玩家不能行动");
  }

  const legal = legalActionsFor(room, player);
  const toCall = legal.toCall;

  if (action === "fold") {
    player.folded = true;
    player.acted = true;
    player.lastAction = timedOut ? "超时弃牌" : "弃牌";
    addLog(room, `${player.nickname} ${player.lastAction}`);
  } else if (action === "check") {
    if (toCall !== 0) throw new Error("当前不能过牌");
    player.acted = true;
    player.lastAction = timedOut ? "超时过牌" : "过牌";
    addLog(room, `${player.nickname} ${player.lastAction}`);
  } else if (action === "call") {
    if (toCall <= 0) throw new Error("当前不需要跟注");
    const paid = commitBet(player, toCall);
    player.acted = true;
    player.lastAction = paid < toCall ? `全下跟注 ${paid}` : `跟注 ${paid}`;
    addLog(room, `${player.nickname} ${player.lastAction}`);
  } else if (action === "raise") {
    applyRaise(room, player, amount, false);
  } else if (action === "all-in") {
    applyRaise(room, player, player.currentBet + player.stack, true);
  } else {
    throw new Error("未知操作");
  }

  advanceIfNeeded(room, player.seat);
}

function applyRaise(room, player, rawAmount, forceAllIn) {
  const targetBet = parseIntStrict(rawAmount, "下注金额");
  const maxBet = player.currentBet + player.stack;
  const oldCurrentBet = room.currentBet;
  const minRaiseTo = oldCurrentBet === 0 ? room.config.bigBlind : oldCurrentBet + room.minRaise;

  if (targetBet <= player.currentBet) {
    throw new Error("下注金额必须大于当前已下注金额");
  }
  if (targetBet > maxBet) {
    throw new Error("下注金额不能超过你的筹码");
  }
  if (!forceAllIn && targetBet <= oldCurrentBet) {
    throw new Error("加注金额必须高于当前下注");
  }
  if (!forceAllIn && targetBet < minRaiseTo) {
    throw new Error(`最小加注到 ${minRaiseTo}`);
  }
  if (forceAllIn && targetBet <= oldCurrentBet && targetBet < maxBet) {
    throw new Error("全下金额不正确");
  }

  const paid = commitBet(player, targetBet - player.currentBet);
  const actualBet = player.currentBet;
  const raiseSize = actualBet - oldCurrentBet;

  if (actualBet > oldCurrentBet) {
    room.currentBet = actualBet;
    if (raiseSize >= room.minRaise) {
      room.minRaise = raiseSize;
    }
  }

  player.acted = true;
  if (forceAllIn) {
    player.lastAction = `全下到 ${actualBet}`;
  } else if (oldCurrentBet === 0) {
    player.lastAction = `下注到 ${actualBet}`;
  } else {
    player.lastAction = `加注到 ${actualBet}`;
  }
  if (paid === 0) {
    throw new Error("没有可下注筹码");
  }
  addLog(room, `${player.nickname} ${player.lastAction}`);
}

function advanceIfNeeded(room, fromSeat) {
  const livePlayers = handPlayers(room).filter((player) => !player.folded);
  if (livePlayers.length === 1) {
    finishByFold(room, livePlayers[0]);
    return;
  }

  if (isBettingComplete(room)) {
    const canBetLater = livePlayers.filter((player) => !player.allIn && player.stack > 0);
    if (room.status === "river" || canBetLater.length <= 1) {
      dealRemainingBoard(room);
      finishShowdown(room);
      return;
    }
    moveToNextStreet(room);
    return;
  }

  setActionSeat(room, nextSeatAfter(room, fromSeat, needsAction(room)));
}

function moveToNextStreet(room) {
  resetStreetBets(room);
  if (room.status === "preflop") {
    room.status = "flop";
    burn(room);
    room.board.push(draw(room), draw(room), draw(room));
    addLog(room, `翻牌：${room.board.join(" ")}`);
  } else if (room.status === "flop") {
    room.status = "turn";
    burn(room);
    room.board.push(draw(room));
    addLog(room, `转牌：${room.board[3]}`);
  } else if (room.status === "turn") {
    room.status = "river";
    burn(room);
    room.board.push(draw(room));
    addLog(room, `河牌：${room.board[4]}`);
  }

  const livePlayers = handPlayers(room).filter((player) => !player.folded);
  const canBetLater = livePlayers.filter((player) => !player.allIn && player.stack > 0);
  if (room.status === "river" && canBetLater.length <= 1) {
    dealRemainingBoard(room);
    finishShowdown(room);
    return;
  }
  if (canBetLater.length <= 1) {
    dealRemainingBoard(room);
    finishShowdown(room);
    return;
  }

  setActionSeat(room, nextSeatAfter(room, room.dealerSeat, needsAction(room)));
}

function resetStreetBets(room) {
  room.currentBet = 0;
  room.minRaise = room.config.bigBlind;
  for (const player of handPlayers(room)) {
    player.currentBet = 0;
    player.acted = false;
    if (!player.allIn && !player.folded) {
      player.lastAction = "";
    }
  }
}

function dealRemainingBoard(room) {
  while (room.board.length < 5) {
    if (room.board.length === 0) {
      burn(room);
      room.board.push(draw(room), draw(room), draw(room));
      addLog(room, `自动发出翻牌：${room.board.join(" ")}`);
    } else if (room.board.length === 3) {
      burn(room);
      room.board.push(draw(room));
      addLog(room, `自动发出转牌：${room.board[3]}`);
    } else if (room.board.length === 4) {
      burn(room);
      room.board.push(draw(room));
      addLog(room, `自动发出河牌：${room.board[4]}`);
    }
  }
}

function finishByFold(room, winner) {
  const pot = potTotal(room);
  winner.stack += pot;
  room.status = "handComplete";
  setActionSeat(room, null);
  room.showdown = false;
  room.lastPot = pot;
  room.pots = [{ amount: pot, winners: [winner.id], eligible: [winner.id], handName: "未摊牌" }];
  room.winners = [{ playerId: winner.id, nickname: winner.nickname, amount: pot, handName: "未摊牌" }];
  winner.lastAction = `赢得 ${pot}`;
  addLog(room, `${winner.nickname} 赢得底池 ${pot}`);
  updateWinStreaks(room);
  saveHandHistory(room);
  scheduleNextHand(room);
  purgePendingRemovedPlayers(room);
  ensureHost(room, true);
}

function finishShowdown(room) {
  const livePlayers = handPlayers(room).filter((player) => !player.folded);
  const evaluations = new Map();
  for (const player of livePlayers) {
    evaluations.set(player.id, evaluateSeven([...player.holeCards, ...room.board]));
  }

  const pots = buildPots(handPlayers(room));
  const winnerRows = [];
  for (const pot of pots) {
    const eligible = pot.eligible
      .map((id) => room.players[id])
      .filter(Boolean);
    if (eligible.length === 0 || pot.amount <= 0) continue;

    let winners = [eligible[0]];
    for (const player of eligible.slice(1)) {
      const compared = compareEvaluations(evaluations.get(player.id), evaluations.get(winners[0].id));
      if (compared > 0) {
        winners = [player];
      } else if (compared === 0) {
        winners.push(player);
      }
    }

    const orderedWinners = orderFromSeat(room, winners, room.dealerSeat);
    const base = Math.floor(pot.amount / orderedWinners.length);
    let remainder = pot.amount % orderedWinners.length;
    const potWinners = [];

    for (const player of orderedWinners) {
      const share = base + (remainder > 0 ? 1 : 0);
      remainder -= remainder > 0 ? 1 : 0;
      player.stack += share;
      const handName = evaluations.get(player.id).name;
      player.lastAction = `赢得 ${share}`;
      winnerRows.push({ playerId: player.id, nickname: player.nickname, amount: share, handName });
      potWinners.push(player.id);
      addLog(room, `${player.nickname} 以 ${handName} 赢得 ${share}`);
    }
    pot.winners = potWinners;
    pot.handName = evaluations.get(orderedWinners[0].id).name;
  }

  room.status = "handComplete";
  setActionSeat(room, null);
  room.showdown = true;
  room.lastPot = potTotal(room);
  room.pots = pots;
  room.winners = winnerRows;
  updateWinStreaks(room);
  saveHandHistory(room);
  scheduleNextHand(room);
  purgePendingRemovedPlayers(room);
  ensureHost(room, true);
}

function updateWinStreaks(room) {
  const winnerIds = new Set(room.winners.map((winner) => winner.playerId));
  for (const player of handPlayers(room)) {
    if (winnerIds.has(player.id)) {
      player.winStreak = (player.winStreak || 0) + 1;
      player.bestWinStreak = Math.max(player.bestWinStreak || 0, player.winStreak);
    } else {
      player.winStreak = 0;
    }
  }

  for (const winner of room.winners) {
    const player = room.players[winner.playerId];
    winner.winStreak = player?.winStreak || 0;
    winner.fireLevel = fireLevelForStreak(winner.winStreak);
  }
}

function fireLevelForStreak(streak) {
  if (streak >= 5) return 3;
  if (streak >= 3) return 2;
  if (streak >= 2) return 1;
  return 0;
}

function saveHandHistory(room) {
  room.handHistory.unshift({
    handNo: room.handNo,
    endedAt: now(),
    board: [...room.board],
    pot: room.lastPot,
    winners: room.winners,
    dealerSeat: room.dealerSeat,
    smallBlind: room.config.smallBlind,
    bigBlind: room.config.bigBlind
  });
  room.handHistory = room.handHistory.slice(0, 80);
}

function setActionSeat(room, seat) {
  room.actionSeat = seat;
  if (ACTIVE_STATUSES.has(room.status) && seat !== null) {
    room.actionDeadlineAt = new Date(Date.now() + room.config.actionTimeout * 1000).toISOString();
  } else {
    room.actionDeadlineAt = null;
  }
}

function scheduleNextHand(room) {
  room.nextHandAt =
    room.nextHandMode === "auto" ? new Date(Date.now() + AUTO_NEXT_HAND_DELAY_MS).toISOString() : null;
}

function advanceRoomClock(room, currentMs = Date.now()) {
  let changed = false;

  if (room.status === PAUSED_STATUS) {
    if (room.pause?.auto && hasConnectedSeatedPlayer(room)) {
      resumePausedState(room, "系统自动继续牌局", { currentMs });
      changed = true;
    }
    return changed;
  }

  if (ACTIVE_STATUSES.has(room.status) && !hasConnectedSeatedPlayer(room)) {
    pauseCurrentState(room, "牌局自动暂停：没有在线入座玩家", { auto: true, currentMs });
    return true;
  }

  if (
    room.status === "handComplete" &&
    room.nextHandMode === "auto" &&
    room.nextHandAt &&
    !hasConnectedSeatedPlayer(room)
  ) {
    pauseCurrentState(room, "自动下一手暂停：没有在线入座玩家", { auto: true, currentMs });
    return true;
  }

  if (
    room.status === "handComplete" &&
    room.nextHandMode === "auto" &&
    !room.nextHandAt &&
    hasConnectedSeatedPlayer(room) &&
    canStartAnotherHand(room)
  ) {
    scheduleNextHand(room);
    addLog(room, "自动下一手恢复：已有在线入座玩家");
    return true;
  }

  if (applyTimeoutAction(room, currentMs)) {
    changed = true;
  }

  const nextHandMs = Date.parse(room.nextHandAt || "");
  if (
    room.status === "handComplete" &&
    room.nextHandMode === "auto" &&
    Number.isFinite(nextHandMs) &&
    nextHandMs <= currentMs
  ) {
    if (!hasConnectedSeatedPlayer(room)) {
      pauseCurrentState(room, "自动下一手暂停：没有在线入座玩家", { auto: true, currentMs });
    } else {
      try {
        autoStartHand(room);
      } catch (error) {
        room.nextHandAt = null;
        addLog(room, `自动开局暂停：${error.message}`);
      }
    }
    changed = true;
  }

  return changed;
}

function pauseCurrentState(room, reason, options = {}) {
  if (room.status === PAUSED_STATUS) return false;
  if (!isPausableStatus(room.status)) {
    throw new Error("当前状态不能暂停");
  }

  const currentMs = options.currentMs ?? Date.now();
  room.pause = {
    status: room.status,
    actionSeat: room.actionSeat,
    actionRemainingMs: remainingMs(room.actionDeadlineAt, currentMs),
    nextHandRemainingMs: remainingMs(room.nextHandAt, currentMs),
    reason,
    auto: Boolean(options.auto),
    byPlayerId: options.byPlayerId || null,
    byNickname: options.byNickname || null,
    at: now()
  };
  room.status = PAUSED_STATUS;
  room.actionDeadlineAt = null;
  room.nextHandAt = null;
  addLog(room, reason);
  return true;
}

function resumePausedState(room, reason, options = {}) {
  if (room.status !== PAUSED_STATUS || !room.pause) {
    throw new Error("牌局当前没有暂停");
  }

  const paused = room.pause;
  if ((ACTIVE_STATUSES.has(paused.status) || paused.status === "handComplete") && !hasConnectedSeatedPlayer(room)) {
    throw new Error("至少需要一名在线入座玩家才能继续");
  }

  const currentMs = options.currentMs ?? Date.now();
  room.status = paused.status || "waiting";
  room.pause = null;

  if (ACTIVE_STATUSES.has(room.status)) {
    room.actionSeat = Number.isInteger(paused.actionSeat) ? paused.actionSeat : room.actionSeat;
    const player = room.actionSeat === null ? null : playerAt(room, room.actionSeat);
    if (!player || !player.inHand || player.folded || player.allIn) {
      advanceIfNeeded(room, room.actionSeat);
    } else {
      room.actionDeadlineAt = new Date(
        currentMs + restoreDelayMs(paused.actionRemainingMs, room.config.actionTimeout * 1000)
      ).toISOString();
    }
  } else {
    room.actionDeadlineAt = null;
    if (room.status === "handComplete" && room.nextHandMode === "auto") {
      room.nextHandAt = new Date(
        currentMs + restoreDelayMs(paused.nextHandRemainingMs, AUTO_NEXT_HAND_DELAY_MS)
      ).toISOString();
    } else {
      room.nextHandAt = null;
    }
  }

  addLog(room, reason);
  return true;
}

function remainingMs(value, currentMs) {
  const deadlineMs = Date.parse(value || "");
  return Number.isFinite(deadlineMs) ? Math.max(0, deadlineMs - currentMs) : null;
}

function restoreDelayMs(value, fallbackMs) {
  const delay = Number(value);
  if (!Number.isFinite(delay) || delay <= 0) return fallbackMs;
  return Math.max(1000, Math.round(delay));
}

function sendChatMessage(room, token, rawMessage) {
  const player = requirePlayer(room, token);
  const message = cleanChatMessage(rawMessage);
  const item = {
    id: `m_${crypto.randomUUID()}`,
    playerId: player.id,
    nickname: player.nickname,
    message,
    at: now()
  };
  room.chatMessages.push(item);
  room.chatMessages = room.chatMessages.slice(-200);
  return item;
}

function buildPots(players) {
  const contributors = players.filter((player) => player.totalBet > 0);
  const levels = [...new Set(contributors.map((player) => player.totalBet))].sort((a, b) => a - b);
  const pots = [];
  let previous = 0;
  for (const level of levels) {
    const involved = contributors.filter((player) => player.totalBet >= level);
    const amount = (level - previous) * involved.length;
    if (amount > 0) {
      pots.push({
        amount,
        eligible: involved.filter((player) => !player.folded).map((player) => player.id),
        contributors: involved.map((player) => player.id),
        winners: []
      });
    }
    previous = level;
  }
  return pots;
}

function resetHandState(room) {
  room.board = [];
  room.deck = [];
  room.burnCards = [];
  room.showdown = false;
  room.lastPot = 0;
  room.pots = [];
  room.winners = [];
  room.currentBet = 0;
  room.minRaise = room.config.bigBlind;
  room.smallBlindSeat = null;
  room.bigBlindSeat = null;
  room.actionSeat = null;
  room.actionDeadlineAt = null;
  room.nextHandAt = null;
}

function settleAfterForcedFold(room, foldedSeat) {
  const livePlayers = handPlayers(room).filter((player) => !player.folded);
  if (livePlayers.length === 1) {
    finishByFold(room, livePlayers[0]);
    return;
  }
  if (room.actionSeat === foldedSeat || isBettingComplete(room)) {
    advanceIfNeeded(room, foldedSeat);
  }
}

function isPausableStatus(status) {
  return status === "waiting" || status === "handComplete" || ACTIVE_STATUSES.has(status);
}

function isHandLocked(room) {
  return ACTIVE_STATUSES.has(room.status) || (room.status === PAUSED_STATUS && ACTIVE_STATUSES.has(room.pause?.status));
}

function canStartAnotherHand(room) {
  return occupiedSeats(room).filter(({ player }) => player.stack > 0).length >= 2;
}

function removePlayer(room, player) {
  if (player.seat !== null && room.seats[player.seat] === player.id) {
    room.seats[player.seat] = null;
  }
  delete room.players[player.id];
  if (room.hostPlayerId === player.id) {
    room.hostPlayerId = null;
  }
}

function purgePendingRemovedPlayers(room) {
  for (const player of Object.values(room.players)) {
    if (player.pendingRemoval) {
      removePlayer(room, player);
    }
  }
}

function getClientState(room, token) {
  ensureHost(room, true);
  const viewer = playerByToken(room, token);
  const seats = room.seats.map((playerId, seatIndex) => {
    const player = playerId ? room.players[playerId] : null;
    if (!player) return null;
    return {
      id: player.id,
      nickname: player.nickname,
      stack: player.stack,
      seat: seatIndex,
      connected: player.connected,
      isHost: player.isHost,
      isDealer: seatIndex === room.dealerSeat,
      isSmallBlind: seatIndex === room.smallBlindSeat,
      isBigBlind: seatIndex === room.bigBlindSeat,
      isAction: seatIndex === room.actionSeat,
      inHand: player.inHand,
      folded: player.folded,
      allIn: player.allIn,
      acted: player.acted,
      pendingRemoval: player.pendingRemoval,
      winStreak: player.winStreak || 0,
      bestWinStreak: player.bestWinStreak || 0,
      fireLevel: fireLevelForStreak(player.winStreak || 0),
      currentBet: player.currentBet,
      totalBet: player.totalBet,
      lastAction: player.lastAction,
      cards: visibleCards(room, viewer, player)
    };
  });
  const players = Object.values(room.players)
    .map((player) => ({
      id: player.id,
      nickname: player.nickname,
      seat: player.seat,
      connected: player.connected,
      isHost: player.isHost,
      winStreak: player.winStreak || 0,
      bestWinStreak: player.bestWinStreak || 0,
      fireLevel: fireLevelForStreak(player.winStreak || 0)
    }))
    .sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      if (a.seat === null && b.seat !== null) return 1;
      if (a.seat !== null && b.seat === null) return -1;
      if (a.seat !== null && b.seat !== null) return a.seat - b.seat;
      return a.nickname.localeCompare(b.nickname, "zh-CN");
    });

  const canAct = Boolean(viewer && viewer.seat === room.actionSeat && ACTIVE_STATUSES.has(room.status));
  const me = viewer
    ? {
        id: viewer.id,
        nickname: viewer.nickname,
        seat: viewer.seat,
        stack: viewer.stack,
        isHost: viewer.isHost,
        canAct,
        legalActions: canAct ? legalActionsFor(room, viewer) : null
      }
    : null;

  return {
    room: {
      code: room.code,
      status: room.status,
      statusLabel: statusLabel(room.status),
      handNo: room.handNo,
      nextHandMode: room.nextHandMode,
      config: room.config,
      dealerSeat: room.dealerSeat,
      smallBlindSeat: room.smallBlindSeat,
      bigBlindSeat: room.bigBlindSeat,
      actionSeat: room.actionSeat,
      actionDeadlineAt: room.actionDeadlineAt,
      nextHandAt: room.nextHandAt,
      currentBet: room.currentBet,
      minRaise: room.minRaise,
      board: room.board,
      pot: isHandLocked(room) ? potTotal(room) : room.lastPot,
      showdown: room.showdown,
      winners: room.winners,
      pots: room.pots,
      pause: room.pause
        ? {
            status: room.pause.status,
            statusLabel: statusLabel(room.pause.status),
            reason: room.pause.reason,
            auto: Boolean(room.pause.auto),
            byPlayerId: room.pause.byPlayerId || null,
            byNickname: room.pause.byNickname || null,
            at: room.pause.at
          }
        : null,
      seatedCount: seats.filter(Boolean).length,
      activeCount: handPlayers(room).filter((player) => player.inHand && !player.folded).length
    },
    me,
    seats,
    players,
    chatMessages: room.chatMessages.slice(-100),
    logs: room.logs.slice(-80).reverse(),
    handHistory: room.handHistory.slice(0, 25),
    serverNow: now()
  };
}

function ensureHost(room, shouldLog) {
  const players = Object.values(room.players);
  if (players.length === 0) return;

  const connectedPlayers = players.filter((player) => player.connected);
  const currentHost =
    (room.hostPlayerId && room.players[room.hostPlayerId]) || players.find((player) => player.isHost) || null;

  if (currentHost && shouldKeepCurrentHost(room, currentHost, connectedPlayers.length > 0)) {
    room.hostPlayerId = currentHost.id;
    for (const player of players) {
      player.isHost = player.id === currentHost.id;
    }
    return;
  }

  const nextHost =
    players.find((player) => player.connected && player.seat !== null) ||
    players.find((player) => player.connected) ||
    currentHost ||
    players[0];

  const changed = !currentHost || currentHost.id !== nextHost.id;
  room.hostPlayerId = nextHost.id;
  room.hostGraceOnDisconnect = false;
  room.hostReassignGraceUntil = null;
  for (const player of players) {
    player.isHost = player.id === nextHost.id;
  }
  if (changed && shouldLog) {
    addLog(room, `${nextHost.nickname} 成为房主`);
  }
}

function shouldKeepCurrentHost(room, host, hasConnectedPlayers) {
  if (host.connected) return true;
  if (!hasConnectedPlayers) return true;

  const graceUntilMs = Date.parse(room.hostReassignGraceUntil || "");
  return Number.isFinite(graceUntilMs) && Date.now() < graceUntilMs;
}

function visibleCards(room, viewer, player) {
  if (!player.inHand || player.holeCards.length === 0) return [];
  if (viewer && viewer.id === player.id) return player.holeCards;
  if (room.status === "handComplete" && room.showdown && !player.folded) return player.holeCards;
  return ["BACK", "BACK"];
}

function legalActionsFor(room, player) {
  const toCall = Math.max(0, room.currentBet - player.currentBet);
  const maxRaiseTo = player.currentBet + player.stack;
  const minRaiseTo = room.currentBet === 0 ? room.config.bigBlind : room.currentBet + room.minRaise;
  return {
    toCall,
    callAmount: Math.min(toCall, player.stack),
    canFold: true,
    canCheck: toCall === 0,
    canCall: toCall > 0 && player.stack > 0,
    canRaise: player.stack > toCall && maxRaiseTo > room.currentBet,
    canAllIn: player.stack > 0,
    minRaiseTo,
    maxRaiseTo,
    currentBet: room.currentBet,
    playerBet: player.currentBet,
    stack: player.stack
  };
}

function needsAction(room) {
  return (player) =>
    player.inHand &&
    !player.folded &&
    !player.allIn &&
    player.stack > 0 &&
    (!player.acted || player.currentBet !== room.currentBet);
}

function isBettingComplete(room) {
  const livePlayers = handPlayers(room).filter((player) => !player.folded);
  if (livePlayers.length <= 1) return true;
  const actors = livePlayers.filter((player) => !player.allIn && player.stack > 0);
  if (actors.length === 0) return true;
  return actors.every((player) => player.acted && player.currentBet === room.currentBet);
}

function postBlind(room, seat, amount, label) {
  const player = playerAt(room, seat);
  if (!player) return;
  const paid = commitBet(player, amount);
  room.currentBet = Math.max(room.currentBet, player.currentBet);
  player.lastAction = `${label} ${paid}`;
  addLog(room, `${player.nickname} 下${label} ${paid}`);
}

function commitBet(player, amount) {
  const paid = Math.min(Math.max(0, amount), player.stack);
  player.stack -= paid;
  player.currentBet += paid;
  player.totalBet += paid;
  if (player.stack === 0) player.allIn = true;
  return paid;
}

function dealHoleCards(room) {
  const first = nextSeatAfter(room, room.dealerSeat, (player) => player.inHand);
  const order = seatOrderFrom(room, first).filter(({ player }) => player.inHand);
  for (let round = 0; round < 2; round += 1) {
    for (const { player } of order) {
      player.holeCards.push(draw(room));
    }
  }
}

function createDeck() {
  const cards = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      cards.push(`${rank}${suit}`);
    }
  }
  return cards;
}

function shuffle(cards) {
  const copy = [...cards];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const random = crypto.randomInt(index + 1);
    [copy[index], copy[random]] = [copy[random], copy[index]];
  }
  return copy;
}

function draw(room) {
  const card = room.deck.pop();
  if (!card) throw new Error("牌堆已经为空");
  return card;
}

function burn(room) {
  room.burnCards.push(draw(room));
}

function evaluateSeven(cards) {
  if (!Array.isArray(cards) || cards.length < 5) {
    throw new Error("至少需要 5 张牌进行比牌");
  }
  const bySuit = new Map();
  for (const card of cards) {
    const suit = card[1];
    if (!bySuit.has(suit)) bySuit.set(suit, []);
    bySuit.get(suit).push(rankValue(card));
  }

  for (const ranks of bySuit.values()) {
    if (ranks.length >= 5) {
      const straightFlush = highestStraight(ranks);
      if (straightFlush) return hand(8, [straightFlush], straightFlush === 14 ? "皇家同花顺" : "同花顺");
    }
  }

  const counts = countRanks(cards);
  const groups = Object.entries(counts)
    .map(([rank, count]) => ({ rank: Number(rank), count }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);

  const quads = groups.filter((group) => group.count === 4).map((group) => group.rank);
  if (quads.length) {
    const quad = quads[0];
    const kicker = topRanks(groups.filter((group) => group.rank !== quad), 1)[0];
    return hand(7, [quad, kicker], "四条");
  }

  const trips = groups.filter((group) => group.count >= 3).map((group) => group.rank);
  const pairs = groups.filter((group) => group.count >= 2).map((group) => group.rank);
  if (trips.length && (pairs.filter((rank) => rank !== trips[0]).length || trips.length > 1)) {
    const trip = trips[0];
    const pair = pairs.filter((rank) => rank !== trip)[0] || trips[1];
    return hand(6, [trip, pair], "葫芦");
  }

  for (const ranks of bySuit.values()) {
    if (ranks.length >= 5) {
      return hand(5, topUniqueRanks(ranks, 5), "同花");
    }
  }

  const straight = highestStraight(cards.map(rankValue));
  if (straight) return hand(4, [straight], "顺子");

  if (trips.length) {
    const trip = trips[0];
    const kickers = topRanks(groups.filter((group) => group.rank !== trip), 2);
    return hand(3, [trip, ...kickers], "三条");
  }

  if (pairs.length >= 2) {
    const [highPair, lowPair] = pairs;
    const kicker = topRanks(groups.filter((group) => group.rank !== highPair && group.rank !== lowPair), 1)[0];
    return hand(2, [highPair, lowPair, kicker], "两对");
  }

  if (pairs.length === 1) {
    const pair = pairs[0];
    const kickers = topRanks(groups.filter((group) => group.rank !== pair), 3);
    return hand(1, [pair, ...kickers], "一对");
  }

  return hand(0, topRanks(groups, 5), "高牌");
}

function hand(category, ranks, name) {
  return { category, ranks, name };
}

function compareEvaluations(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const length = Math.max(a.ranks.length, b.ranks.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a.ranks[index] || 0) - (b.ranks[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function highestStraight(ranks) {
  const unique = [...new Set(ranks)].sort((a, b) => b - a);
  if (unique.includes(14)) unique.push(1);
  for (let index = 0; index <= unique.length - 5; index += 1) {
    const start = unique[index];
    let ok = true;
    for (let offset = 1; offset < 5; offset += 1) {
      if (unique[index + offset] !== start - offset) {
        ok = false;
        break;
      }
    }
    if (ok) return start;
  }
  return 0;
}

function countRanks(cards) {
  const counts = {};
  for (const card of cards) {
    const rank = rankValue(card);
    counts[rank] = (counts[rank] || 0) + 1;
  }
  return counts;
}

function rankValue(card) {
  return RANK_VALUES[card[0]];
}

function topRanks(groups, count) {
  return groups
    .map((group) => group.rank)
    .sort((a, b) => b - a)
    .slice(0, count);
}

function topUniqueRanks(ranks, count) {
  return [...new Set(ranks)].sort((a, b) => b - a).slice(0, count);
}

function compareSeat(a, b) {
  return a.seat - b.seat;
}

function occupiedSeats(room) {
  return room.seats
    .map((playerId, seat) => ({ seat, player: playerId ? room.players[playerId] : null }))
    .filter(({ player }) => player)
    .sort(compareSeat);
}

function hasConnectedSeatedPlayer(room) {
  return occupiedSeats(room).some(({ player }) => player.connected);
}

function handPlayers(room) {
  return Object.values(room.players).filter((player) => player.inHand);
}

function playerAt(room, seat) {
  const playerId = room.seats[seat];
  return playerId ? room.players[playerId] : null;
}

function playerByToken(room, token) {
  if (!token) return null;
  return Object.values(room.players).find((player) => player.token === token) || null;
}

function requirePlayer(room, token) {
  const player = playerByToken(room, token);
  if (!player) throw new Error("请先输入昵称进入房间");
  player.lastSeenAt = now();
  return player;
}

function requireHost(room, token) {
  const player = requirePlayer(room, token);
  if (!player.isHost) throw new Error("只有房主可以执行该操作");
  return player;
}

function nextSeatAfter(room, seat, predicate) {
  for (let offset = 1; offset <= MAX_SEATS; offset += 1) {
    const index = (seat + offset + MAX_SEATS) % MAX_SEATS;
    const player = playerAt(room, index);
    if (player && predicate(player, index)) return index;
  }
  return null;
}

function seatOrderFrom(room, startSeat) {
  const order = [];
  for (let offset = 0; offset < MAX_SEATS; offset += 1) {
    const seat = (startSeat + offset + MAX_SEATS) % MAX_SEATS;
    const player = playerAt(room, seat);
    if (player) order.push({ seat, player });
  }
  return order;
}

function orderFromSeat(room, players, startSeat) {
  const set = new Set(players.map((player) => player.id));
  return seatOrderFrom(room, (startSeat + 1) % MAX_SEATS)
    .map(({ player }) => player)
    .filter((player) => set.has(player.id));
}

function potTotal(room) {
  return handPlayers(room).reduce((sum, player) => sum + player.totalBet, 0);
}

function cleanNickname(value) {
  const name = String(value || "").trim().slice(0, 20);
  if (!name) throw new Error("请输入昵称");
  return name;
}

function cleanChatMessage(value) {
  const message = String(value || "").trim().replace(/\s+/g, " ").slice(0, 200);
  if (!message) throw new Error("消息不能为空");
  return message;
}

function parseSeat(value) {
  const seat = Number(value);
  if (!Number.isInteger(seat) || seat < 0 || seat >= MAX_SEATS) {
    throw new Error("座位不正确");
  }
  return seat;
}

function parseIntStrict(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number)) {
    throw new Error(`${label} 必须是整数`);
  }
  return number;
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function ensureConfigEditable(room) {
  if (ACTIVE_STATUSES.has(room.status) || room.status === PAUSED_STATUS) {
    throw new Error("牌局进行中不能修改");
  }
}

function addLog(room, message) {
  room.logs.push({ at: now(), message });
  room.logs = room.logs.slice(-240);
}

function statusLabel(status) {
  return (
    {
      waiting: "等待开局",
      preflop: "翻前",
      flop: "翻牌",
      turn: "转牌",
      river: "河牌",
      handComplete: "本手结束",
      paused: "已暂停"
    }[status] || status
  );
}

function now() {
  return new Date().toISOString();
}

module.exports = {
  ACTIVE_STATUSES,
  advanceRoomClock,
  applyAction,
  applyTimeoutAction,
  autoStartHand,
  compareEvaluations,
  createRoom,
  evaluateSeven,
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
};
