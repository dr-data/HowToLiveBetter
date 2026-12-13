/**
 * Minimal Sudoku game logic + DOM rendering.
 * Pure functions are exported for Node testing; DOM init runs only in browsers.
 */

/** Parse an 81-char puzzle string into a 9x9 board array (dots become 0). */
function parseBoard(puzzle) {
  if (puzzle.length !== 81) throw new Error("puzzle must be 81 chars");
  const rows = [];
  for (let i = 0; i < 9; i++) {
    rows.push(puzzle.slice(i * 9, (i + 1) * 9).split("").map(c => c === "." ? 0 : Number(c)));
  }
  return rows;
}

/** Check whether a board is a valid, complete Sudoku solution. */
function isValid(board) {
  for (let i = 0; i < 9; i++) {
    const seen = new Set();
    for (let j = 0; j < 9; j++) {
      const v = board[i][j];
      if (v < 1 || v > 9 || seen.has(v)) return false;
      seen.add(v);
    }
  }
  for (let j = 0; j < 9; j++) {
    const seen = new Set();
    for (let i = 0; i < 9; i++) {
      const v = board[i][j];
      if (v < 1 || v > 9 || seen.has(v)) return false;
      seen.add(v);
    }
  }
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const seen = new Set();
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          const v = board[r * 3 + i][c * 3 + j];
          if (v < 1 || v > 9 || seen.has(v)) return false;
          seen.add(v);
        }
      }
    }
  }
  return true;
}

/** Shuffle an array in place (Fisher–Yates). */
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Generate a complete valid solution via backtracking. */
function generateFull() {
  const board = Array.from({ length: 9 }, () => Array(9).fill(0));

  /** Check that a candidate value conflicts with no filled cell in its row, column, or block. */
  function valid(row, col, value) {
    for (let j = 0; j < 9; j++) {
      if (board[row][j] !== 0 && board[row][j] === value) return false;
    }
    for (let i = 0; i < 9; i++) {
      if (board[i][col] !== 0 && board[i][col] === value) return false;
    }
    const baseRow = row - (row % 3);
    const baseCol = col - (col % 3);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        if (board[baseRow + r][baseCol + c] !== 0 && board[baseRow + r][baseCol + c] === value) return false;
      }
    }
    return true;
  }

  /** Recursively fill every empty cell until the board is complete. */
  function fill(index) {
    if (index === 81) return true;
    const row = Math.floor(index / 9);
    const col = index % 9;
    const candidates = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const value of candidates) {
      if (valid(row, col, value)) {
        board[row][col] = value;
        if (fill(index + 1)) return true;
        board[row][col] = 0;
      }
    }
    return false;
  }

  if (!fill(0)) throw new Error("generation failed");
  return board;
}

/** Remove cells from a solved board to create a playable puzzle (returns a copy, leaving the solution intact). */
function makePuzzle(board, holes) {
  const copy = board.map(row => row.map(v => v));
  const idx = shuffle(Array.from({ length: 81 }, (_, i) => i));
  for (let k = 0; k < holes; k++) {
    const i = idx[k];
    const row = Math.floor(i / 9);
    const col = i % 9;
    copy[row][col] = 0;
  }
  return copy;
}

/** Render an 81-cell puzzle: blanks are empty and editable, clues are fixed. */
function renderBoard(board) {
  const el = document.getElementById("board");
  el.innerHTML = "";
  for (let i = 0; i < 81; i++) {
    const row = Math.floor(i / 9);
    const col = i % 9;
    const cell = document.createElement("div");
    const isBlank = board[row][col] === 0;
    cell.className = "cell" + (isBlank ? "" : " given");
    cell.textContent = isBlank ? "" : String(board[row][col]);
    cell.dataset.index = String(i);
    el.appendChild(cell);
  }
}

/** Attach keyboard handlers so players can fill in blank cells only. */
function attachHandlers() {
  const cells = document.querySelectorAll(".cell");
  for (const cell of cells) {
    if (cell.classList.contains("given")) continue;
    cell.addEventListener("click", () => {
      const prev = document.querySelector(".cell.selected");
      if (prev) prev.classList.remove("selected");
      cell.classList.add("selected");
    });
    cell.addEventListener("keydown", (event) => {
      const key = event.key;
      if (key >= "1" && key <= "9") {
        cell.textContent = key;
        event.preventDefault();
      } else if (key === "Backspace" || key === "Delete") {
        cell.textContent = "";
        event.preventDefault();
      }
    });
  }
}

/** Verify the player's filled board against the generated solution. */
function check(playerBoard, solution) {
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < 9; j++) {
      if (playerBoard[i][j] !== solution[i][j]) return false;
    }
  }
  return true;
}

/** Read the current board state from rendered cells (empty blanks count as 0). */
function readBoard() {
  const cells = document.querySelectorAll(".cell");
  const board = Array.from({ length: 9 }, () => Array(9).fill(0));
  for (let i = 0; i < 81; i++) {
    const row = Math.floor(i / 9);
    const col = i % 9;
    const text = cells[i].textContent;
    board[row][col] = text === "" ? 0 : Number(text);
  }
  return board;
}

/** Start a new game: generate, hide clues, render, and wire handlers. */
function newGame(holes) {
  const solved = generateFull();
  const puzzle = makePuzzle(solved, holes);
  renderBoard(puzzle);
  attachHandlers();
  document.getElementById("status").textContent = "Fill in the blanks, then press Check.";
  window.__solution = solved;
}

/** Validate the player's board and report the result. */
function checkGame() {
  const player = readBoard();
  const ok = check(player, window.__solution);
  document.getElementById("status").textContent = ok
    ? "Correct! Puzzle solved."
    : "Not quite — keep filling.";
}

/** Wire up the control buttons. */
function attachButtons() {
  document.getElementById("check").addEventListener("click", checkGame);
  document.getElementById("new").addEventListener("click", () => newGame(30));
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    newGame(30);
    attachButtons();
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseBoard, isValid, generateFull, makePuzzle, check };
}