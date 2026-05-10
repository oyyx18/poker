const assert = require("node:assert/strict");
const { compareEvaluations, evaluateSeven } = require("../src/game");

function beats(left, right) {
  assert.ok(compareEvaluations(evaluateSeven(left), evaluateSeven(right)) > 0);
}

assert.equal(evaluateSeven(["AS", "KS", "QS", "JS", "TS", "2D", "3C"]).name, "皇家同花顺");
assert.equal(evaluateSeven(["9S", "8S", "7S", "6S", "5S", "AD", "KC"]).name, "同花顺");
assert.equal(evaluateSeven(["AS", "AD", "AC", "AH", "5S", "2D", "3C"]).name, "四条");
assert.equal(evaluateSeven(["AS", "AD", "AC", "KS", "KD", "2D", "3C"]).name, "葫芦");
assert.equal(evaluateSeven(["AS", "TS", "8S", "6S", "3S", "2D", "KC"]).name, "同花");
assert.equal(evaluateSeven(["AS", "2D", "3C", "4H", "5S", "9D", "KC"]).name, "顺子");

beats(["AS", "AD", "AC", "AH", "5S", "2D", "3C"], ["KS", "KD", "KC", "QS", "QD", "2D", "3C"]);
beats(["AS", "KS", "QS", "JS", "9S", "2D", "3C"], ["AH", "KH", "QH", "JH", "8H", "2S", "3D"]);
beats(["AS", "AD", "KC", "KH", "QS", "2D", "3C"], ["AS", "AD", "QC", "QH", "KS", "2D", "3C"]);

console.log("Evaluator tests passed");
