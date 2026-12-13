const { isValid, parseBoard, generateFull, makePuzzle, check } = require("./app.js");

let passed = 0;
let failed = 0;

function assert(name, condition) {
  if (condition) {
    passed++;
    console.log(`PASS: ${name}`);
  } else {
    failed++;
    console.log(`FAIL: ${name}`);
  }
}

// parseBoard: generate a puzzle string, parse it back, verify shape and values
const full = generateFull();
const puzzleBoard = makePuzzle(full, 30);
const puzzleString = puzzleBoard
  .map(row => row.map(v => v === 0 ? "." : String(v)).join(""))
  .join("");
const board = parseBoard(puzzleString);
assert("parseBoard shape", board.length === 9 && board[0].length === 9);
assert("parseBoard blanks", board.flat().filter(v => v === 0).length === 30);

// isValid on the generated solution
assert("generateFull valid", isValid(full));
assert("generateFull complete", full.every(row => row.every(v => v >= 1 && v <= 9)));

// isValid detects duplicates
const dup = full.map(row => row.map(v => v));
dup[0][0] = dup[0][1];
assert("isValid detects duplicate", !isValid(dup));

// makePuzzle hole count verified above via parseBoard blanks
assert("makePuzzle hole count", puzzleBoard.flat().filter(v => v === 0).length === 30);

// check matches player board to solution
const playerBoard = puzzleBoard.map(row => row.map(v => v));
// fill blanks with solution values
for (let i = 0; i < 9; i++) {
  for (let j = 0; j < 9; j++) {
    if (playerBoard[i][j] === 0) playerBoard[i][j] = full[i][j];
  }
}
assert("check solved board", check(playerBoard, full));

// check fails on wrong board
const wrong = playerBoard.map(row => row.map(v => v));
wrong[0][0] = 10; // invalid value
assert("check fails wrong board", !check(wrong, full));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);