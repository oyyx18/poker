const assert = require("node:assert/strict");
const {
  applyAction,
  createRoom,
  joinRoom,
  seatPlayer,
  setConnected,
  startHand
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

const hostRoom = createRoom();
const oldHost = joinRoom(hostRoom, "OldHost");
const nextHost = joinRoom(hostRoom, "NextHost");
seatPlayer(hostRoom, nextHost.token, 0);
setConnected(hostRoom, oldHost.token, false);
assert.equal(hostRoom.players[nextHost.id].isHost, true);

console.log("Game flow tests passed");
