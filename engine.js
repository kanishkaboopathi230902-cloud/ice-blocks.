/* Pure, headless game engine for the ice-block pushing training game.
 * - Single-tile ice block pushing (no pulling, no time pressure)
 * - Full unlimited undo history
 * - Exact simple-deadlock square precomputation (reverse-pull BFS from pedestals)
 * - Sound runtime deadlock detector: corner, dead_wall, wall_pair, cluster
 */
(function (root) {
  'use strict';

  const DIRS = [
    { name: 'up', dx: 0, dy: -1 },
    { name: 'down', dx: 0, dy: 1 },
    { name: 'left', dx: -1, dy: 0 },
    { name: 'right', dx: 1, dy: 0 },
  ];

  const DEADLOCK_COPY = {
    corner: {
      badge: 'Corner Lock',
      message: 'Pinned in a corner — there is no side left to push from. Press Z to undo.',
    },
    dead_wall: {
      badge: 'Wall Pin',
      message: 'Flush against a bare wall with no pedestal along it. Press Z to undo.',
    },
    wall_pair: {
      badge: 'Frozen Pair',
      message: 'Two blocks pressed together along a wall lock each other in place. Press Z to undo.',
    },
    cluster: {
      badge: '2×2 Freeze',
      message: 'Four walls and blocks form a solid square that can never shift. Press Z to undo.',
    },
    horizontal_trap: {
      badge: 'Row Lock',
      message: 'This horizontal block cannot reach any pedestal left or right from here. Press Z to undo.',
    },
    vertical_trap: {
      badge: 'Column Lock',
      message: 'This vertical block cannot reach any pedestal up or down from here. Press Z to undo.',
    },
    wrong_zone_lock: {
      badge: 'Wrong Zone',
      message: 'A block is trapped on another block’s target zone. Press Z to undo.',
    },
  };

  function isGoalMatch(level, box) {
    const k = key(box.x, box.y);
    if (!level.goals.has(k)) return false;
    if (!level.hasZones) return true;
    return level.goalZones.get(k) === box.zone;
  }

  function isWrongZone(level, box) {
    if (!level.hasZones) return false;
    const k = key(box.x, box.y);
    return level.goals.has(k) && level.goalZones.get(k) !== box.zone;
  }

  function getPushAxis(def) {
    if (def.pushAxis === 'horizontal' || def.pushAxis === 'vertical') return def.pushAxis;
    if (def.horizontalOnly) return 'horizontal';
    return 'all';
  }

  function getAxisDirs(pushAxis) {
    if (pushAxis === 'horizontal') return DIRS.filter((d) => d.dy === 0);
    if (pushAxis === 'vertical') return DIRS.filter((d) => d.dx === 0);
    return DIRS;
  }

  function isAxisAllowed(pushAxis, dx, dy) {
    if (pushAxis === 'horizontal') return dy === 0;
    if (pushAxis === 'vertical') return dx === 0;
    return true;
  }

  function key(x, y) {
    return `${x},${y}`;
  }

  function parseKey(k) {
    const idx = k.indexOf(',');
    return { x: Number(k.slice(0, idx)), y: Number(k.slice(idx + 1)) };
  }

  function parseLevel(levelDef) {
    const grid = levelDef.grid;
    const height = grid.length;
    const width = Math.max(...grid.map((r) => r.length));
    const walls = new Set();
    const floors = new Set();
    const goals = new Set();
    const goalZones = new Map();
    const boxes = [];
    let player = { x: 0, y: 0 };

    // Optional zone assignments: { cyan: { box: [x,y], goal: [x,y] }, ... }
    const boxZoneLookup = new Map();
    const zoneDefs = levelDef.zones || null;
    const hasZones = Boolean(zoneDefs);
    if (zoneDefs) {
      for (const [zName, zInfo] of Object.entries(zoneDefs)) {
        if (zInfo.box) boxZoneLookup.set(key(zInfo.box[0], zInfo.box[1]), zName);
        if (zInfo.goal) goalZones.set(key(zInfo.goal[0], zInfo.goal[1]), zName);
      }
    }

    for (let y = 0; y < height; y++) {
      const row = grid[y];
      for (let x = 0; x < width; x++) {
        const ch = x < row.length ? row[x] : ' ';
        const k = key(x, y);
        if (ch === '#') {
          walls.add(k);
        } else if (ch === ' ') {
          continue;
        } else {
          floors.add(k);
          if (ch === 'G') {
            goals.add(k);
          } else if (ch === 'B') {
            boxes.push({ id: boxes.length, x, y, zone: boxZoneLookup.get(k) || null });
          } else if (ch === '*') {
            goals.add(k);
            boxes.push({ id: boxes.length, x, y, zone: boxZoneLookup.get(k) || null });
          } else if (ch === 'P') {
            player = { x, y };
          } else if (ch === '+') {
            goals.add(k);
            player = { x, y };
          }
        }
      }
    }

    const pushAxis = getPushAxis(levelDef);
    const horizontalOnly = pushAxis === 'horizontal';
    const deadSquares = computeDeadSquares(floors, goals, pushAxis);
    const deadSquaresByZone = new Map();
    if (hasZones) {
      for (const [zName, zInfo] of Object.entries(zoneDefs)) {
        if (zInfo.goal) {
          const zGoals = new Set([key(zInfo.goal[0], zInfo.goal[1])]);
          deadSquaresByZone.set(zName, computeDeadSquares(floors, zGoals, pushAxis));
        }
      }
    }
    const deadReasons = new Map();
    for (const dk of deadSquares) {
      if (pushAxis === 'horizontal') {
        deadReasons.set(dk, 'horizontal_trap');
        continue;
      }
      if (pushAxis === 'vertical') {
        deadReasons.set(dk, 'vertical_trap');
        continue;
      }
      const { x, y } = parseKey(dk);
      const up = walls.has(key(x, y - 1));
      const down = walls.has(key(x, y + 1));
      const left = walls.has(key(x - 1, y));
      const right = walls.has(key(x + 1, y));
      deadReasons.set(dk, (up || down) && (left || right) ? 'corner' : 'dead_wall');
    }

    const restrictedSquares = new Set();
    for (const fk of floors) {
      if (deadSquares.has(fk) || goals.has(fk)) continue;
      const { x, y } = parseKey(fk);
      let openNeighbors = 0;
      for (const { dx, dy } of DIRS) {
        if (floors.has(key(x + dx, y + dy))) openNeighbors++;
      }
      if (openNeighbors <= 2) {
        restrictedSquares.add(fk);
      }
    }

    const switches = (levelDef.switches || []).map((s) => ({ x: s.x, y: s.y }));
    const barriers = (levelDef.barriers || []).map((b) => ({ x: b.x, y: b.y, phase: b.phase ? 1 : 0 }));
    const switchSet = new Set(switches.map((s) => key(s.x, s.y)));
    const barrierMap = new Map(barriers.map((b) => [key(b.x, b.y), b]));

    return {
      def: levelDef,
      pushAxis,
      horizontalOnly,
      hasZones,
      goalZones,
      switches,
      switchSet,
      barriers,
      barrierMap,
      width,
      height,
      walls,
      floors,
      goals,
      deadSquares,
      deadSquaresByZone,
      restrictedSquares,
      deadReasons,
      initialPlayer: player,
      initialBoxes: boxes,
    };
  }

  /**
   * Reverse-pull BFS from every target pedestal assuming no other boxes exist.
   * Any floor tile NOT reached can NEVER hold a box that reaches a pedestal.
   * Respects pushAxis ('horizontal', 'vertical', or 'all').
   */
  function computeDeadSquares(floors, goals, pushAxis = 'all') {
    const pushDirs = getAxisDirs(pushAxis);
    const alive = new Set();
    const queue = [];
    for (const gk of goals) {
      alive.add(gk);
      queue.push(parseKey(gk));
    }
    let head = 0;
    while (head < queue.length) {
      const { x: bx, y: by } = queue[head++];
      for (const { dx, dy } of pushDirs) {
        const prevB = key(bx - dx, by - dy);
        const prevP = key(bx - 2 * dx, by - 2 * dy);
        if (floors.has(prevB) && floors.has(prevP) && !alive.has(prevB)) {
          alive.add(prevB);
          queue.push({ x: bx - dx, y: by - dy });
        }
      }
    }
    const dead = new Set();
    for (const fk of floors) {
      if (!alive.has(fk)) {
        dead.add(fk);
      }
    }
    return dead;
  }

  function detectDeadlocks(level, boxes) {
    const boxMap = new Map();
    for (const b of boxes) {
      boxMap.set(key(b.x, b.y), b);
    }

    // boxId -> reason string
    const stuck = new Map();

    // 1. Simple dead squares (corner, bare dead wall, or single-axis dead end)
    for (const b of boxes) {
      const k = key(b.x, b.y);
      if (isGoalMatch(level, b)) continue;
      if (level.hasZones && b.zone && level.deadSquaresByZone.has(b.zone)) {
        const zDead = level.deadSquaresByZone.get(b.zone);
        if (zDead.has(k)) {
          stuck.set(b.id, isWrongZone(level, b) ? 'wrong_zone_lock' : (level.deadReasons.get(k) || 'corner'));
        }
      } else if (level.deadSquares.has(k)) {
        const fallback =
          level.pushAxis === 'horizontal'
            ? 'horizontal_trap'
            : level.pushAxis === 'vertical'
              ? 'vertical_trap'
              : 'corner';
        stuck.set(b.id, level.deadReasons.get(k) || fallback);
      }
    }

    // 1b. Single-axis mode: a non-goal block pinned on both ends along its axis is locked.
    if (level.pushAxis === 'horizontal' || level.pushAxis === 'vertical') {
      const isH = level.pushAxis === 'horizontal';
      const trapKey = isH ? 'horizontal_trap' : 'vertical_trap';
      for (const b of boxes) {
        const bk = key(b.x, b.y);
        if (level.goals.has(bk)) continue;
        const aKey = isH ? key(b.x - 1, b.y) : key(b.x, b.y - 1);
        const bKey = isH ? key(b.x + 1, b.y) : key(b.x, b.y + 1);
        const aBlocked = level.walls.has(aKey) || boxMap.has(aKey);
        const bBlocked = level.walls.has(bKey) || boxMap.has(bKey);
        if (aBlocked && bBlocked) {
          stuck.set(b.id, trapKey);
        }
      }
      return stuck;
    }

    // 2. Adjacent pair flush against the same wall (wall_pair)
    for (const b of boxes) {
      const bk = key(b.x, b.y);
      // Horizontal pair flush against top or bottom wall
      const rightK = key(b.x + 1, b.y);
      if (boxMap.has(rightK)) {
        const nb = boxMap.get(rightK);
        const sameTop = level.walls.has(key(b.x, b.y - 1)) && level.walls.has(key(b.x + 1, b.y - 1));
        const sameBot = level.walls.has(key(b.x, b.y + 1)) && level.walls.has(key(b.x + 1, b.y + 1));
        if (sameTop || sameBot) {
          if (!level.goals.has(bk) || !level.goals.has(rightK)) {
            if (!level.goals.has(bk) && !stuck.has(b.id)) stuck.set(b.id, 'wall_pair');
            if (!level.goals.has(rightK) && !stuck.has(nb.id)) stuck.set(nb.id, 'wall_pair');
          }
        }
      }
      // Vertical pair flush against left or right wall
      const downK = key(b.x, b.y + 1);
      if (boxMap.has(downK)) {
        const nb = boxMap.get(downK);
        const sameLeft = level.walls.has(key(b.x - 1, b.y)) && level.walls.has(key(b.x - 1, b.y + 1));
        const sameRight = level.walls.has(key(b.x + 1, b.y)) && level.walls.has(key(b.x + 1, b.y + 1));
        if (sameLeft || sameRight) {
          if (!level.goals.has(bk) || !level.goals.has(downK)) {
            if (!level.goals.has(bk) && !stuck.has(b.id)) stuck.set(b.id, 'wall_pair');
            if (!level.goals.has(downK) && !stuck.has(nb.id)) stuck.set(nb.id, 'wall_pair');
          }
        }
      }
    }

    // 3. General 2x2 freeze cluster of walls + boxes
    const checkedOrigins = new Set();
    for (const b of boxes) {
      const origins = [
        [b.x - 1, b.y - 1],
        [b.x, b.y - 1],
        [b.x - 1, b.y],
        [b.x, b.y],
      ];
      for (const [ox, oy] of origins) {
        const ok = key(ox, oy);
        if (checkedOrigins.has(ok)) continue;
        checkedOrigins.add(ok);
        const coords = [
          key(ox, oy),
          key(ox + 1, oy),
          key(ox, oy + 1),
          key(ox + 1, oy + 1),
        ];
        if (coords.every((c) => level.walls.has(c) || boxMap.has(c))) {
          const clusterBoxes = coords.filter((c) => boxMap.has(c)).map((c) => boxMap.get(c));
          if (clusterBoxes.some((cb) => !level.goals.has(key(cb.x, cb.y)))) {
            for (const cb of clusterBoxes) {
              if (!level.goals.has(key(cb.x, cb.y)) && !stuck.has(cb.id)) {
                stuck.set(cb.id, 'cluster');
              }
            }
          }
        }
      }
    }

    return stuck;
  }

  function cloneBoxes(boxes) {
    return boxes.map((b) => ({ id: b.id, x: b.x, y: b.y, zone: b.zone || null }));
  }

  function isSolved(level, boxes) {
    for (const b of boxes) {
      if (!isGoalMatch(level, b)) return false;
    }
    return true;
  }

  function countOnGoal(level, boxes) {
    let n = 0;
    for (const b of boxes) {
      if (isGoalMatch(level, b)) n++;
    }
    return n;
  }

  function countWrongZone(level, boxes) {
    if (!level.hasZones) return 0;
    let n = 0;
    for (const b of boxes) {
      if (isWrongZone(level, b)) n++;
    }
    return n;
  }

  function createBlockers(levelDef) {
    const defs = levelDef.blockers || [];
    return defs.map((def) => {
      const startIndex = Math.max(0, Math.min(def.path.length - 1, def.startIndex || 0));
      const dir = def.dir === -1 ? -1 : 1;
      const cur = def.path[startIndex];
      const nextIdx = getNextBlockerIndex(def.path.length, startIndex, dir).index;
      const nxt = def.path[nextIdx];
      return {
        id: def.id,
        kind: def.kind || 'sentinel', // 'sentinel' (tags player) | 'gate' (solid moving obstacle)
        path: def.path.map((p) => ({ x: p.x, y: p.y })),
        index: startIndex,
        dir,
        interval: def.interval || 0.65,
        timer: 0,
        x: cur.x,
        y: cur.y,
        nextX: nxt.x,
        nextY: nxt.y,
        progress: 0,
      };
    });
  }

  function getNextBlockerIndex(len, idx, dir) {
    if (len <= 1) return { index: 0, dir: 1 };
    let next = idx + dir;
    let nextDir = dir;
    if (next >= len) {
      nextDir = -1;
      next = len - 2;
    } else if (next < 0) {
      nextDir = 1;
      next = 1;
    }
    return { index: next, dir: nextDir };
  }

  function hasBlockerAt(state, x, y, ignoreId = null) {
    for (const blk of state.blockers) {
      if (ignoreId !== null && blk.id === ignoreId) continue;
      if (blk.x === x && blk.y === y) return true;
    }
    return false;
  }

  function isBarrierRaised(state, x, y) {
    const bar = state.level.barrierMap.get(key(x, y));
    if (!bar) return false;
    if (bar.phase !== state.phase) return false;
    // Stay safely retracted if player or any ice block currently occupies this tile
    if (state.player.x === x && state.player.y === y) return false;
    if (state.boxes.some((b) => b.x === x && b.y === y)) return false;
    return true;
  }

  function createState(levelDef) {
    const level = parseLevel(levelDef);
    const boxes = cloneBoxes(level.initialBoxes);
    const stuck = detectDeadlocks(level, boxes);
    const timeLimit = typeof levelDef.timeLimit === 'number' ? levelDef.timeLimit : null;
    const moveLimit = typeof levelDef.moveLimit === 'number' ? levelDef.moveLimit : null;
    return {
      level,
      player: { x: level.initialPlayer.x, y: level.initialPlayer.y },
      facing: { dx: 1, dy: 0 },
      boxes,
      blockers: createBlockers(levelDef),
      phase: 0,
      steps: 0,
      pushes: 0,
      history: [],
      stuck,
      solved: isSolved(level, boxes),
      failed: null, // null | 'timeout' | 'hit' | 'moves'
      timeLimit,
      timeLeft: timeLimit,
      timerActive: false,
      moveLimit,
      movesLeft: moveLimit,
      onGoalCount: countOnGoal(level, boxes),
      wrongZoneCount: countWrongZone(level, boxes),
      lastEvent: { type: 'load' },
    };
  }

  function tryMove(state, dx, dy) {
    if (state.solved || state.failed) {
      return { moved: false, reason: state.solved ? 'solved' : state.failed };
    }

    // Start the countdown on first intentional move in escalated rooms
    if (state.timeLimit !== null && !state.timerActive) {
      state.timerActive = true;
    }

    const { level } = state;
    state.facing = { dx, dy };

    const nx = state.player.x + dx;
    const ny = state.player.y + dy;
    const nk = key(nx, ny);

    if (!level.floors.has(nk)) {
      state.lastEvent = { type: 'bump', dx, dy };
      return { moved: false, reason: 'wall' };
    }

    if (hasBlockerAt(state, nx, ny)) {
      state.lastEvent = { type: 'bump', dx, dy, blocker: true };
      return { moved: false, reason: 'blocker' };
    }

    if (isBarrierRaised(state, nx, ny)) {
      state.lastEvent = { type: 'bump', dx, dy, barrier: true };
      return { moved: false, reason: 'barrier' };
    }

    const boxIdx = state.boxes.findIndex((b) => b.x === nx && b.y === ny);
    let pushedBox = null;

    if (boxIdx !== -1) {
      if (!isAxisAllowed(level.pushAxis, dx, dy)) {
        state.lastEvent = { type: 'bump', dx, dy, boxId: state.boxes[boxIdx].id, axisLocked: true };
        return { moved: false, reason: 'axis_locked' };
      }
      const bx = nx + dx;
      const by = ny + dy;
      const bk = key(bx, by);
      const blockedByWall = !level.floors.has(bk);
      const blockedByBox = state.boxes.some((b) => b.x === bx && b.y === by);
      const blockedByBlocker = hasBlockerAt(state, bx, by);
      const blockedByBarrier = isBarrierRaised(state, bx, by);
      if (blockedByWall || blockedByBox || blockedByBlocker || blockedByBarrier) {
        state.lastEvent = { type: 'bump', dx, dy, boxId: state.boxes[boxIdx].id, blocker: blockedByBlocker, barrier: blockedByBarrier };
        return { moved: false, reason: blockedByBarrier ? 'barrier' : blockedByBlocker ? 'blocker' : blockedByBox ? 'box' : 'wall' };
      }

      // Save snapshot for unlimited undo
      state.history.push({
        player: { x: state.player.x, y: state.player.y },
        facing: { dx: state.facing.dx, dy: state.facing.dy },
        boxes: cloneBoxes(state.boxes),
        phase: state.phase,
        steps: state.steps,
        pushes: state.pushes,
      });

      const prevStuckSize = state.stuck.size;
      const prevOnGoal = isGoalMatch(level, state.boxes[boxIdx]);
      state.boxes[boxIdx].x = bx;
      state.boxes[boxIdx].y = by;
      const landedOnGoal = isGoalMatch(level, state.boxes[boxIdx]);
      const landedOnWrongGoal = isWrongZone(level, state.boxes[boxIdx]);
      pushedBox = {
        id: state.boxes[boxIdx].id,
        fromX: nx,
        fromY: ny,
        toX: bx,
        toY: by,
        landedOnGoal,
        landedOnWrongGoal,
        leftGoal: prevOnGoal && !landedOnGoal,
      };
      state.pushes += 1;
      state.player.x = nx;
      state.player.y = ny;
      let toggledPhase = false;
      if (level.switchSet.has(nk)) {
        state.phase = state.phase === 0 ? 1 : 0;
        toggledPhase = true;
      }
      state.steps += 1;
      if (state.moveLimit !== null) {
        state.movesLeft = Math.max(0, state.moveLimit - state.steps);
      }
      state.stuck = detectDeadlocks(level, state.boxes);
      state.onGoalCount = countOnGoal(level, state.boxes);
      state.wrongZoneCount = countWrongZone(level, state.boxes);
      state.solved = isSolved(level, state.boxes);
      if (!state.solved && state.moveLimit !== null && state.movesLeft <= 0) {
        state.failed = 'moves';
      }

      const newDeadlock = state.stuck.size > prevStuckSize || (state.stuck.has(pushedBox.id) && prevStuckSize === 0);
      const deadlockReason = state.stuck.get(pushedBox.id) || null;
      state.lastEvent = {
        type: 'push',
        dx,
        dy,
        pushedBox,
        newDeadlock,
        deadlockReason,
        toggledPhase,
        solved: state.solved,
        failed: state.failed,
      };
      return { moved: true, pushed: true, ...state.lastEvent };
    }

    // Simple walk step
    state.history.push({
      player: { x: state.player.x, y: state.player.y },
      facing: { dx: state.facing.dx, dy: state.facing.dy },
      boxes: cloneBoxes(state.boxes),
      phase: state.phase,
      steps: state.steps,
      pushes: state.pushes,
    });
    state.player.x = nx;
    state.player.y = ny;
    let toggledPhase = false;
    if (level.switchSet.has(nk)) {
      state.phase = state.phase === 0 ? 1 : 0;
      toggledPhase = true;
    }
    state.steps += 1;
    if (state.moveLimit !== null) {
      state.movesLeft = Math.max(0, state.moveLimit - state.steps);
      if (!state.solved && state.movesLeft <= 0) {
        state.failed = 'moves';
      }
    }
    state.lastEvent = { type: 'step', dx, dy, toggledPhase, failed: state.failed };
    return { moved: true, pushed: false, type: 'step', dx, dy, toggledPhase, failed: state.failed };
  }

  function undo(state) {
    if ((state.failed && state.failed !== 'moves') || state.history.length === 0) {
      return false;
    }
    const prev = state.history[state.history.length - 1];
    // Prevent undoing directly inside a currently patrolling blocker
    if (hasBlockerAt(state, prev.player.x, prev.player.y) || prev.boxes.some((b) => hasBlockerAt(state, b.x, b.y))) {
      state.lastEvent = { type: 'undo_blocked' };
      return false;
    }
    state.history.pop();
    state.player = prev.player;
    state.facing = prev.facing;
    state.boxes = prev.boxes;
    state.phase = typeof prev.phase === 'number' ? prev.phase : 0;
    state.steps = prev.steps;
    state.pushes = prev.pushes;
    state.failed = null;
    if (state.moveLimit !== null) {
      state.movesLeft = Math.max(0, state.moveLimit - state.steps);
    }
    state.stuck = detectDeadlocks(state.level, state.boxes);
    state.onGoalCount = countOnGoal(state.level, state.boxes);
    state.wrongZoneCount = countWrongZone(state.level, state.boxes);
    state.solved = isSolved(state.level, state.boxes);
    state.lastEvent = { type: 'undo' };
    return true;
  }

  function reset(state) {
    const isFresh =
      state.steps === 0 &&
      !state.solved &&
      !state.failed &&
      state.history.length === 0 &&
      (state.timeLimit === null || state.timeLeft === state.timeLimit);
    if (isFresh) {
      return false;
    }
    state.player = { x: state.level.initialPlayer.x, y: state.level.initialPlayer.y };
    state.facing = { dx: 1, dy: 0 };
    state.boxes = cloneBoxes(state.level.initialBoxes);
    state.blockers = createBlockers(state.level.def);
    state.phase = 0;
    state.steps = 0;
    state.pushes = 0;
    state.history = [];
    state.stuck = detectDeadlocks(state.level, state.boxes);
    state.onGoalCount = countOnGoal(state.level, state.boxes);
    state.wrongZoneCount = countWrongZone(state.level, state.boxes);
    state.solved = isSolved(state.level, state.boxes);
    state.failed = null;
    state.timeLeft = state.timeLimit;
    state.timerActive = false;
    state.movesLeft = state.moveLimit;
    state.lastEvent = { type: 'reset' };
    return true;
  }

  /**
   * Advances moving blockers and room countdown timer.
   * Blockers always patrol smoothly so players can read their rhythm even before first move;
   * countdown timer begins on the first player move so reading the room is fair.
   * Returns { hit: boolean, timeout: boolean, bouncedIds: string[] }.
   */
  function stepTime(state, dt) {
    const out = { hit: false, timeout: false, bouncedIds: [] };
    if (state.solved || state.failed) return out;

    // 1. Advance countdown timer if active
    if (state.timeLimit !== null && state.timerActive) {
      state.timeLeft = Math.max(0, state.timeLeft - dt);
      if (state.timeLeft <= 0) {
        state.failed = 'timeout';
        state.lastEvent = { type: 'timeout' };
        out.timeout = true;
        return out;
      }
    }

    // 2. Advance moving blockers
    for (const blk of state.blockers) {
      blk.timer += dt;
      while (blk.timer >= blk.interval) {
        blk.timer -= blk.interval;
        const step = getNextBlockerIndex(blk.path.length, blk.index, blk.dir);
        const target = blk.path[step.index];
        const hitBox = state.boxes.some((b) => b.x === target.x && b.y === target.y);
        const hitBlocker = hasBlockerAt(state, target.x, target.y, blk.id);
        const hitPlayerAsGate = blk.kind === 'gate' && target.x === state.player.x && target.y === state.player.y;

        if (hitBox || hitBlocker || hitPlayerAsGate) {
          // Bounce back cleanly along the rail without overlapping the ice block / other blocker / player (for gates)
          blk.dir = -step.dir;
          const rev = getNextBlockerIndex(blk.path.length, blk.index, blk.dir);
          const revPt = blk.path[rev.index];
          blk.nextX = revPt.x;
          blk.nextY = revPt.y;
          out.bouncedIds.push(blk.id);
        } else {
          blk.index = step.index;
          blk.dir = step.dir;
          blk.x = target.x;
          blk.y = target.y;
          const upcoming = getNextBlockerIndex(blk.path.length, blk.index, blk.dir);
          blk.nextX = blk.path[upcoming.index].x;
          blk.nextY = blk.path[upcoming.index].y;

          if (blk.kind !== 'gate' && blk.x === state.player.x && blk.y === state.player.y) {
            // Only fail if player has started moving (grace before first move on load)
            if (state.timerActive || state.steps > 0) {
              state.failed = 'hit';
              state.lastEvent = { type: 'hit', blockerId: blk.id };
              out.hit = true;
              return out;
            }
          }
        }
      }
      blk.progress = Math.max(0, Math.min(1, blk.timer / blk.interval));
    }

    return out;
  }

  function getPrimaryDeadlock(state) {
    if (state.stuck.size === 0) return null;
    // Prefer specific teaching messages
    const priority = ['wrong_zone_lock', 'wall_pair', 'cluster', 'horizontal_trap', 'vertical_trap', 'corner', 'dead_wall'];
    const reasons = Array.from(state.stuck.values());
    for (const p of priority) {
      if (reasons.includes(p)) {
        return { reason: p, count: state.stuck.size, ...DEADLOCK_COPY[p] };
      }
    }
    const r = reasons[0];
    return { reason: r, count: state.stuck.size, ...DEADLOCK_COPY[r] };
  }

  /**
   * Checks whether an ice block currently has a valid push available in any direction
   * (purely local physical affordance, used for subtle hover/guide cues).
   */
  function getOpenPushDirections(state, box) {
    const pushDirs = getAxisDirs(state.level.pushAxis);
    const dirs = [];
    for (const d of pushDirs) {
      const standK = key(box.x - d.dx, box.y - d.dy);
      const destK = key(box.x + d.dx, box.y + d.dy);
      const standOpen = state.level.floors.has(standK) && !state.boxes.some((b) => b.x === box.x - d.dx && b.y === box.y - d.dy);
      const destOpen = state.level.floors.has(destK) && !state.boxes.some((b) => b.x === box.x + d.dx && b.y === box.y + d.dy);
      if (standOpen && destOpen) dirs.push(d);
    }
    return dirs;
  }

  /**
   * Non-mutating check of what happens if the player steps or pushes in (dx, dy).
   * Returns null if not adjacent to a pushable ice block, otherwise:
   *   { boxId, toX, toY, blocked, landsOnGoal, wouldDeadlock, deadlockReason }
   */
  function previewPush(state, dx, dy) {
    if (state.solved) return null;
    const { level } = state;
    const nx = state.player.x + dx;
    const ny = state.player.y + dy;
    const boxIdx = state.boxes.findIndex((b) => b.x === nx && b.y === ny);
    if (boxIdx === -1) return null;

    const box = state.boxes[boxIdx];
    if (!isAxisAllowed(level.pushAxis, dx, dy)) {
      return { boxId: box.id, toX: nx + dx, toY: ny + dy, blocked: true, axisLocked: true, landsOnGoal: false, wouldDeadlock: false, deadlockReason: null };
    }
    const tx = nx + dx;
    const ty = ny + dy;
    const tk = key(tx, ty);
    const blocked =
      !level.floors.has(tk) ||
      state.boxes.some((b) => b.x === tx && b.y === ty) ||
      hasBlockerAt(state, tx, ty) ||
      isBarrierRaised(state, tx, ty);
    if (blocked) {
      return { boxId: box.id, toX: tx, toY: ty, blocked: true, landsOnGoal: false, wouldDeadlock: false, deadlockReason: null };
    }

    const nextBoxes = cloneBoxes(state.boxes);
    nextBoxes[boxIdx].x = tx;
    nextBoxes[boxIdx].y = ty;
    const nextStuck = detectDeadlocks(level, nextBoxes);
    const deadlockReason = nextStuck.get(box.id) || null;
    const landsOnGoal = isGoalMatch(level, nextBoxes[boxIdx]);
    const landsOnWrongGoal = isWrongZone(level, nextBoxes[boxIdx]);
    return {
      boxId: box.id,
      toX: tx,
      toY: ty,
      blocked: false,
      landsOnGoal,
      landsOnWrongGoal,
      wouldDeadlock: Boolean(deadlockReason),
      deadlockReason,
    };
  }

  root.IceEngine = {
    DIRS,
    DEADLOCK_COPY,
    key,
    parseKey,
    parseLevel,
    createState,
    tryMove,
    undo,
    reset,
    stepTime,
    detectDeadlocks,
    getPrimaryDeadlock,
    getOpenPushDirections,
    previewPush,
    hasBlockerAt,
    isBarrierRaised,
    isGoalMatch,
    isWrongZone,
  };
})(typeof window !== 'undefined' ? window : globalThis);
