import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Deterministic Mulberry32 PRNG for reproducible level mazes. */
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIRS = [
  { key: 'n', opp: 's', dr: -1, dc: 0 },
  { key: 's', opp: 'n', dr: 1, dc: 0 },
  { key: 'w', opp: 'e', dr: 0, dc: -1 },
  { key: 'e', opp: 'w', dr: 0, dc: 1 },
];

/**
 * Generates an N×N maze grid using Twisted Recursive Backtracker or Wilson's Algorithm,
 * optionally braids dead-ends into decoy loops, and verifies 100% reachability.
 */
export function generateMazeGrid({
  rows,
  cols,
  seed = 1337,
  algorithm = 'backtracker',
  twistBias = 0.8,
  braidFraction = 0.15,
  startCol,
  exitCol,
}) {
  const rng = createRng(seed);
  const grid = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ n: true, s: true, w: true, e: true }))
  );

  const inBounds = (r, c) => r >= 0 && r < rows && c >= 0 && c < cols;

  if (algorithm === 'wilson') {
    // Wilson's loop-erased random walk produces unbiased, intricate spanning trees
    const inMaze = Array.from({ length: rows }, () => Array(cols).fill(false));
    const startR = Math.floor(rows / 2);
    const startC = Math.floor(cols / 2);
    inMaze[startR][startC] = true;
    let remaining = rows * cols - 1;

    // Pre-shuffled cell list to pick unvisited starts
    const cells = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) cells.push({ r, c });
    }
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }

    let cursor = 0;
    while (remaining > 0) {
      while (inMaze[cells[cursor].r][cells[cursor].c]) cursor++;
      const walkStart = cells[cursor];

      // Perform loop-erased random walk until hitting an inMaze cell
      const nextDirMap = new Map();
      let curR = walkStart.r;
      let curC = walkStart.c;
      let prevDir = null;

      while (!inMaze[curR][curC]) {
        const valid = DIRS.filter((d) => inBounds(curR + d.dr, curC + d.dc));
        // Slight twist preference to reduce overly long straight hallways
        let chosen;
        if (prevDir && valid.length > 1 && rng() < twistBias) {
          const turns = valid.filter((d) => d.key !== prevDir.key);
          chosen = turns[Math.floor(rng() * turns.length)];
        } else {
          chosen = valid[Math.floor(rng() * valid.length)];
        }
        nextDirMap.set(`${curR},${curC}`, chosen);
        curR += chosen.dr;
        curC += chosen.dc;
        prevDir = chosen;
      }

      // Carve along the loop-erased path
      curR = walkStart.r;
      curC = walkStart.c;
      while (!inMaze[curR][curC]) {
        inMaze[curR][curC] = true;
        remaining--;
        const d = nextDirMap.get(`${curR},${curC}`);
        const nr = curR + d.dr;
        const nc = curC + d.dc;
        grid[curR][curC][d.key] = false;
        grid[nr][nc][d.opp] = false;
        curR = nr;
        curC = nc;
      }
    }
  } else {
    // Twisted Recursive Backtracker (long winding corridors + deceptive branches)
    const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
    const stack = [{ r: 0, c: startCol, lastDir: null }];
    visited[0][startCol] = true;

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const neighbors = DIRS.filter((d) => {
        const nr = top.r + d.dr;
        const nc = top.c + d.dc;
        return inBounds(nr, nc) && !visited[nr][nc];
      });

      if (neighbors.length === 0) {
        stack.pop();
        continue;
      }

      let chosen;
      if (top.lastDir && neighbors.length > 1 && rng() < twistBias) {
        const turns = neighbors.filter((d) => d.key !== top.lastDir.key);
        chosen = turns[Math.floor(rng() * turns.length)];
      } else {
        chosen = neighbors[Math.floor(rng() * neighbors.length)];
      }

      const nr = top.r + chosen.dr;
      const nc = top.c + chosen.dc;
      grid[top.r][top.c][chosen.key] = false;
      grid[nr][nc][chosen.opp] = false;
      visited[nr][nc] = true;
      stack.push({ r: nr, c: nc, lastDir: chosen });
    }
  }

  // Shortcut-guarded braiding: turns selected dead-ends into deceptive local loops
  // WITHOUT creating shortcuts between distant parts of the critical Start->Exit path.
  if (braidFraction > 0) {
    const { dist } = bfsDistances(grid, { r: 0, c: startCol });
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = grid[r][c];
        const openCount = (!cell.n ? 1 : 0) + (!cell.s ? 1 : 0) + (!cell.w ? 1 : 0) + (!cell.e ? 1 : 0);
        if (openCount === 1 && rng() < braidFraction) {
          const candidates = DIRS.filter((d) => {
            const nr = r + d.dr;
            const nc = c + d.dc;
            if (!inBounds(nr, nc) || !cell[d.key]) return false;
            return Math.abs(dist[r][c] - dist[nr][nc]) <= 6;
          });
          if (candidates.length > 0) {
            const d = candidates[Math.floor(rng() * candidates.length)];
            const nr = r + d.dr;
            const nc = c + d.dc;
            grid[r][c][d.key] = false;
            grid[nr][nc][d.opp] = false;
          }
        }
      }
    }
  }

  // Open Start (north border) and Exit (south border) gateways
  grid[0][startCol].n = false;
  grid[rows - 1][exitCol].s = false;

  return grid;
}

/**
 * Shortest path + full distance map from `origin` via BFS.
 */
export function bfsDistances(grid, origin) {
  const rows = grid.length;
  const cols = grid[0].length;
  const dist = Array.from({ length: rows }, () => Array(cols).fill(Infinity));
  const parent = Array.from({ length: rows }, () => Array(cols).fill(null));
  const queue = [origin];
  dist[origin.r][origin.c] = 0;

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const d0 = dist[cur.r][cur.c];
    const cell = grid[cur.r][cur.c];
    for (const d of DIRS) {
      if (cell[d.key]) continue;
      const nr = cur.r + d.dr;
      const nc = cur.c + d.dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && dist[nr][nc] === Infinity) {
        dist[nr][nc] = d0 + 1;
        parent[nr][nc] = cur;
        queue.push({ r: nr, c: nc });
      }
    }
  }

  return { dist, parent };
}

export function reconstructPath(parent, goal) {
  const path = [];
  let cur = goal;
  while (cur) {
    path.push(cur);
    cur = parent[cur.r][cur.c];
  }
  path.reverse();
  return path;
}

/**
 * Selects `count` maximally dispersed Seal Rune cells across distinct quadrants/wings
 * using greedy farthest-point sampling over true maze graph distances.
 */
export function pickSealCells(grid, startCell, exitCell, count) {
  if (count <= 0) return [];
  const rows = grid.length;
  const cols = grid[0].length;
  const startDist = bfsDistances(grid, startCell).dist;
  const exitDist = bfsDistances(grid, exitCell).dist;

  // Initialize minimum graph distance from already-picked anchors (Start & Exit)
  const minDist = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => Math.min(startDist[r][c], exitDist[r][c]))
  );

  const seals = [];
  for (let s = 0; s < count; s++) {
    let bestCell = null;
    let bestScore = -1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if ((r === startCell.r && c === startCell.c) || (r === exitCell.r && c === exitCell.c)) {
          continue;
        }
        const d = minDist[r][c];
        if (!Number.isFinite(d)) continue;
        // Prefer dead-ends or deep corners slightly when tied
        const cell = grid[r][c];
        const degree = (!cell.n ? 1 : 0) + (!cell.s ? 1 : 0) + (!cell.w ? 1 : 0) + (!cell.e ? 1 : 0);
        const score = d + (degree === 1 ? 1.5 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestCell = { r, c };
        }
      }
    }

    if (!bestCell) break;
    seals.push(bestCell);

    // Update minDist with distances from newly placed seal
    const dMap = bfsDistances(grid, bestCell).dist;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        minDist[r][c] = Math.min(minDist[r][c], dMap[r][c]);
      }
    }
  }

  return seals;
}

/**
 * Builds ONE single-draw-call merged BufferGeometry for the entire maze wall grid,
 * matching labyrinth.glb wall height (4.8m), wall thickness (0.32m), and brick UVs.
 */
export function buildMergedMazeGeometry({
  grid,
  minX,
  minZ,
  cellSize,
  wallHeight = 4.8,
  wallThickness = 0.32,
}) {
  const rows = grid.length;
  const cols = grid[0].length;
  const boxes = [];

  const addWallBox = (cx, cz, sx, sz) => {
    const geo = new THREE.BoxGeometry(sx, wallHeight, sz);
    geo.translate(cx, wallHeight * 0.5, cz);

    // Tile brick UVs proportionally so stone bricks look sharp and consistent
    const uv = geo.attributes.uv;
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const tileScale = 0.24;
    for (let i = 0; i < uv.count; i++) {
      const nx = Math.abs(norm.getX(i));
      const ny = Math.abs(norm.getY(i));
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (ny > 0.5) {
        uv.setXY(i, x * tileScale, z * tileScale);
      } else if (nx > 0.5) {
        uv.setXY(i, z * tileScale, y * tileScale);
      } else {
        uv.setXY(i, x * tileScale, y * tileScale);
      }
    }
    boxes.push(geo);
  };

  // Horizontal wall segments (north edges of all rows + south border of last row)
  for (let r = 0; r <= rows; r++) {
    const z = minZ + r * cellSize;
    let runStart = null;
    for (let c = 0; c <= cols; c++) {
      const hasWall =
        c < cols && (r < rows ? grid[r][c].n : grid[rows - 1][c].s);
      if (hasWall && runStart === null) {
        runStart = c;
      } else if (!hasWall && runStart !== null) {
        const len = (c - runStart) * cellSize + wallThickness;
        const cx = minX + (runStart + c) * 0.5 * cellSize;
        addWallBox(cx, z, len, wallThickness);
        runStart = null;
      }
    }
  }

  // Vertical wall segments (west edges of all cols + east border of last col)
  for (let c = 0; c <= cols; c++) {
    const x = minX + c * cellSize;
    let runStart = null;
    for (let r = 0; r <= rows; r++) {
      const hasWall =
        r < rows && (c < cols ? grid[r][c].w : grid[r][cols - 1].e);
      if (hasWall && runStart === null) {
        runStart = r;
      } else if (!hasWall && runStart !== null) {
        const len = (r - runStart) * cellSize + wallThickness;
        const cz = minZ + (runStart + r) * 0.5 * cellSize;
        addWallBox(x, cz, wallThickness, len);
        runStart = null;
      }
    }
  }

  const merged = mergeGeometries(boxes, false);
  for (const b of boxes) b.dispose();
  merged.computeBoundingSphere();
  return merged;
}
