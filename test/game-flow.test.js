const assert = require("node:assert/strict");
const {
  advanceRoomClock,
  applyAction,
  applyTimeoutAction,
  createRoom,
  getClientState,
  joinRoom,
  kickOfflinePlayer,
  seatPlayer,
  sendChatMessage,
  setConnected,
  setNextHandMode,
  startHand,
  pauseRoom,
  restartGame,
  resumeRoom,
  transferHost,
  updateConfig
} = require("../src/game");

const room = createRoom();
const alice = joinRoom(room, "Alice");
const bob = joinRoom(room, "Bob");

seatPlayer(room, alice.token, 0);
seatPlayer(room, bob.token, 1);
startHand(room, alice.token);

assert.equal(room.status, "preflop");
assert.equal(room.actionSeat, 0);

applyAction(room, alice.token, "call");
applyAction(room, bob.token, "check");
assert.equal(room.status, "flop");
assert.equal(room.board.length, 3);

applyAction(room, bob.token, "check");
applyAction(room, alice.token, "check");
assert.equal(room.status, "turn");
assert.equal(room.board.length, 4);

applyAction(room, bob.token, "check");
applyAction(room, alice.token, "check");
assert.equal(room.status, "river");
assert.equal(room.board.length, 5);

applyAction(room, bob.token, "check");
applyAction(room, alice.token, "check");
assert.equal(room.status, "handComplete");
assert.equal(room.showdown, true);
assert.equal(room.lastPot, 40);
assert.equal(room.players[alice.id].stack + room.players[bob.id].stack, 4000);
assert.ok(room.nextHandAt);

advanceRoomClock(room, Date.parse(room.nextHandAt) + 1);
assert.equal(room.status, "preflop");
assert.equal(room.handNo, 2);
assert.ok(room.actionDeadlineAt);

const timeoutRoom = createRoom();
const carol = joinRoom(timeoutRoom, "Carol");
const dave = joinRoom(timeoutRoom, "Dave");
seatPlayer(timeoutRoom, carol.token, 0);
seatPlayer(timeoutRoom, dave.token, 1);
updateConfig(timeoutRoom, carol.token, { actionTimeout: 3 });
sendChatMessage(timeoutRoom, carol.token, " hello table ");
startHand(timeoutRoom, carol.token);
applyTimeoutAction(timeoutRoom, Date.parse(timeoutRoom.actionDeadlineAt) + 1);
assert.equal(timeoutRoom.status, "handComplete");
assert.equal(timeoutRoom.players[carol.id].lastAction, "超时弃牌");
assert.equal(getClientState(timeoutRoom, dave.token).chatMessages.at(-1).message, "hello table");

const hostRoom = createRoom();
const oldHost = joinRoom(hostRoom, "OldHost");
const nextHost = joinRoom(hostRoom, "NextHost");
seatPlayer(hostRoom, nextHost.token, 0);
setConnected(hostRoom, oldHost.token, false);
assert.equal(hostRoom.players[nextHost.id].isHost, true);

const transferRoom = createRoom();
const transferAlice = joinRoom(transferRoom, "TransferAlice");
const transferBob = joinRoom(transferRoom, "TransferBob");
const transferCarol = joinRoom(transferRoom, "TransferCarol");
setConnected(transferRoom, transferCarol.token, false);
assert.throws(() => transferHost(transferRoom, transferAlice.token, transferCarol.id), /在线/);
transferHost(transferRoom, transferAlice.token, transferBob.id);
assert.equal(transferRoom.players[transferAlice.id].isHost, false);
assert.equal(transferRoom.players[transferBob.id].isHost, true);
setConnected(transferRoom, transferBob.token, false);
assert.equal(transferRoom.players[transferBob.id].isHost, true);
setConnected(transferRoom, transferBob.token, true);
assert.equal(transferRoom.players[transferBob.id].isHost, true);

const pauseRoomCase = createRoom();
const pauseAlice = joinRoom(pauseRoomCase, "PauseAlice");
const pauseBob = joinRoom(pauseRoomCase, "PauseBob");
seatPlayer(pauseRoomCase, pauseAlice.token, 0);
seatPlayer(pauseRoomCase, pauseBob.token, 1);
startHand(pauseRoomCase, pauseAlice.token);
const pausedActionSeat = pauseRoomCase.actionSeat;
setConnected(pauseRoomCase, pauseAlice.token, false);
setConnected(pauseRoomCase, pauseBob.token, false);
assert.equal(advanceRoomClock(pauseRoomCase), true);
assert.equal(pauseRoomCase.status, "paused");
assert.equal(pauseRoomCase.pause.status, "preflop");
assert.equal(pauseRoomCase.actionDeadlineAt, null);
setConnected(pauseRoomCase, pauseAlice.token, true);
assert.equal(advanceRoomClock(pauseRoomCase), true);
assert.equal(pauseRoomCase.status, "preflop");
assert.equal(pauseRoomCase.actionSeat, pausedActionSeat);
assert.ok(pauseRoomCase.actionDeadlineAt);

pauseRoom(pauseRoomCase, pauseAlice.token);
assert.equal(pauseRoomCase.status, "paused");
resumeRoom(pauseRoomCase, pauseAlice.token);
assert.equal(pauseRoomCase.status, "preflop");

const manualRoom = createRoom();
const manualAlice = joinRoom(manualRoom, "ManualAlice");
const manualBob = joinRoom(manualRoom, "ManualBob");
seatPlayer(manualRoom, manualAlice.token, 0);
seatPlayer(manualRoom, manualBob.token, 1);
setNextHandMode(manualRoom, manualAlice.token, "manual");
startHand(manualRoom, manualAlice.token);
applyAction(manualRoom, manualAlice.token, "fold");
assert.equal(manualRoom.status, "handComplete");
assert.equal(manualRoom.nextHandAt, null);
advanceRoomClock(manualRoom, Date.now() + 10_000);
assert.equal(manualRoom.handNo, 1);
startHand(manualRoom, manualAlice.token);
assert.equal(manualRoom.handNo, 2);

const recoveredAutoRoom = createRoom();
const recoveredAlice = joinRoom(recoveredAutoRoom, "RecoveredAlice");
const recoveredBob = joinRoom(recoveredAutoRoom, "RecoveredBob");
seatPlayer(recoveredAutoRoom, recoveredAlice.token, 0);
seatPlayer(recoveredAutoRoom, recoveredBob.token, 1);
startHand(recoveredAutoRoom, recoveredAlice.token);
applyAction(recoveredAutoRoom, recoveredAlice.token, "fold");
recoveredAutoRoom.nextHandAt = null;
assert.equal(advanceRoomClock(recoveredAutoRoom), true);
assert.ok(recoveredAutoRoom.nextHandAt);

const streakRoom = createRoom();
const streakAlice = joinRoom(streakRoom, "StreakAlice");
const streakBob = joinRoom(streakRoom, "StreakBob");
seatPlayer(streakRoom, streakAlice.token, 0);
seatPlayer(streakRoom, streakBob.token, 1);
setNextHandMode(streakRoom, streakAlice.token, "manual");
startHand(streakRoom, streakAlice.token);
applyAction(streakRoom, streakAlice.token, "fold");
assert.equal(streakRoom.players[streakBob.id].winStreak, 1);
startHand(streakRoom, streakAlice.token);
applyAction(streakRoom, streakBob.token, "raise", 40);
applyAction(streakRoom, streakAlice.token, "fold");
assert.equal(streakRoom.players[streakBob.id].winStreak, 2);
assert.equal(getClientState(streakRoom, streakAlice.token).seats[1].fireLevel, 1);

const kickRoom = createRoom();
const kickHost = joinRoom(kickRoom, "KickHost");
const kickActor = joinRoom(kickRoom, "KickActor");
const kickTarget = joinRoom(kickRoom, "KickTarget");
seatPlayer(kickRoom, kickActor.token, 0);
seatPlayer(kickRoom, kickTarget.token, 1);
setConnected(kickRoom, kickTarget.token, false);
kickOfflinePlayer(kickRoom, kickActor.token, kickTarget.id);
assert.equal(kickRoom.players[kickTarget.id], undefined);
assert.equal(kickRoom.seats[1], null);
assert.equal(kickRoom.players[kickHost.id].isHost || kickRoom.players[kickActor.id].isHost, true);

restartGame(manualRoom, manualAlice.token);
assert.equal(manualRoom.status, "waiting");
assert.equal(manualRoom.handNo, 0);
assert.equal(manualRoom.handHistory.length, 0);
assert.equal(manualRoom.players[manualAlice.id].stack, manualRoom.config.startingStack);

console.log("Game flow tests passed");
