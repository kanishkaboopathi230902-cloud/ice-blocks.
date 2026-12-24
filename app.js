/* High-DPI Canvas renderer and interaction controller for Glacier Lab.
 * Visual priorities:
 *   - Calm, bright-on-deep contrast: translucent faceted ice blocks on cool glazed tiles
 *   - Immediate affordance: subtle safe-lane guide chevron on Room 1, glowing amber pedestals
 *   - Clear non-punitive feedback: coral-amber frost lock + badge on permanently stuck blocks
 *   - Toggleable Stuck Zones lens (H) painting mathematically proven dead squares
 */
(function () {
  'use strict';

  const LEVELS = window.TRAINING_LEVELS;
  const Engine = window.IceEngine;
  const sound = new window.SoundEngine();

  const STORAGE_KEY = 'glacier-lab-completed-v1';

  const dom = {
    levelStrip: document.getElementById('level-strip'),
    roomPill: document.getElementById('room-pill'),
    roomTitle: document.getElementById('room-title'),
    roomLesson: document.getElementById('room-lesson'),
    statPlaced: document.getElementById('stat-placed'),
    statPushes: document.getElementById('stat-pushes'),
    statSteps: document.getElementById('stat-steps'),
    statTimerWrap: document.getElementById('stat-timer-wrap'),
    statTime: document.getElementById('stat-time'),
    statMovesWrap: document.getElementById('stat-moves-wrap'),
    statMovesLeft: document.getElementById('stat-moves-left'),
    timerBar: document.getElementById('timer-bar'),
    timerBarFill: document.getElementById('timer-bar-fill'),
    legendZones: document.getElementById('legend-zones'),
    legendSwitch: document.getElementById('legend-switch'),
    legendGate: document.getElementById('legend-gate'),
    legendBlocker: document.getElementById('legend-blocker'),
    canvasWrap: document.getElementById('canvas-wrap'),
    canvas: document.getElementById('game-canvas'),
    completeOverlay: document.getElementById('complete-overlay'),
    resultCard: document.getElementById('result-card'),
    completeBadge: document.getElementById('complete-badge'),
    completeTitle: document.getElementById('complete-title'),
    completeSummary: document.getElementById('complete-summary'),
    btnReplay: document.getElementById('btn-replay'),
    btnNext: document.getElementById('btn-next'),
    statusBanner: document.getElementById('status-banner'),
    statusBadge: document.getElementById('status-badge'),
    statusText: document.getElementById('status-text'),
    btnBannerUndo: document.getElementById('btn-banner-undo'),
    btnUndo: document.getElementById('btn-undo'),
    btnReset: document.getElementById('btn-reset'),
    btnZones: document.getElementById('btn-zones'),
    btnSound: document.getElementById('btn-sound'),
    iconSoundOn: document.getElementById('icon-sound-on'),
    iconSoundOff: document.getElementById('icon-sound-off'),
  };

  const ctx = dom.canvas.getContext('2d');
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const app = {
    levelIndex: 0,
    state: null,
    completed: loadCompleted(),
    showDangerZones: true,
    hoverTile: null,
    // Layout metrics computed on resize / level load
    viewW: 900,
    viewH: 560,
    tile: 64,
    originX: 0,
    originY: 0,
    // Visual interpolation state
    visualPlayer: { x: 0, y: 0 },
    visualBoxes: new Map(), // id -> { x, y, pulse }
    visualBlockers: new Map(), // id -> { x, y, pulse }
    bumpOffset: { x: 0, y: 0, timer: 0 },
    particles: [],
    walkQueue: [],
    walkCooldown: 0,
    lastTickSecond: null,
    noticeText: null,
    noticeTimer: 0,
    time: 0,
    lastFrame: 0,
  };

  function loadCompleted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return new Set();
      return new Set(JSON.parse(raw));
    } catch {
      return new Set();
    }
  }

  function saveCompleted() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(app.completed)));
    } catch {
      // ignore storage restrictions
    }
  }

  function buildLevelStrip() {
    dom.levelStrip.innerHTML = '';
    LEVELS.forEach((lvl, idx) => {
      if (idx > 0 && LEVELS[idx - 1].tier !== lvl.tier) {
        const div = document.createElement('span');
        div.className = 'level-divider';
        div.setAttribute('aria-hidden', 'true');
        dom.levelStrip.appendChild(div);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      const isEsc = lvl.tier === 'escalation';
      const isHoriz = lvl.tier === 'horizontal';
      const isVert = lvl.tier === 'vertical';
      const isTight = lvl.tier === 'tight';
      const isGates = lvl.tier === 'gates';
      const isTimed = lvl.tier === 'timed';
      const isMoves = lvl.tier === 'moves';
      btn.className =
        'level-btn' +
        (isEsc ? ' is-escalation' : '') +
        (isHoriz ? ' is-horizontal' : '') +
        (isVert ? ' is-vertical' : '') +
        (isTight ? ' is-tight' : '') +
        (isGates ? ' is-gates' : '') +
        (isTimed ? ' is-timed' : '') +
        (isMoves ? ' is-moves' : '') +
        (idx === app.levelIndex ? ' active' : '');
      btn.dataset.index = String(idx);
      const num = String(lvl.id).padStart(2, '0');
      btn.innerHTML = `<span>${num}</span>${app.completed.has(lvl.id) ? '<span class="done-dot" aria-label="completed"></span>' : ''}`;
      const limitTag = lvl.timeLimit ? ` (${lvl.timeLimit}s)` : lvl.moveLimit ? ` (${lvl.moveLimit} moves)` : ' (No timer)';
      btn.title = `${num} · ${lvl.title}${limitTag}`;
      btn.setAttribute('aria-current', idx === app.levelIndex ? 'true' : 'false');
      btn.addEventListener('click', () => loadLevel(idx));
      dom.levelStrip.appendChild(btn);
    });
  }

  function syncVisualsImmediate() {
    app.visualPlayer.x = app.state.player.x;
    app.visualPlayer.y = app.state.player.y;
    app.visualBoxes.clear();
    for (const b of app.state.boxes) {
      app.visualBoxes.set(b.id, { x: b.x, y: b.y, pulse: 0 });
    }
    app.visualBlockers.clear();
    for (const blk of app.state.blockers) {
      app.visualBlockers.set(blk.id, { x: blk.x, y: blk.y, pulse: 0 });
    }
    app.bumpOffset = { x: 0, y: 0, timer: 0 };
  }

  function loadLevel(idx) {
    app.levelIndex = Math.max(0, Math.min(LEVELS.length - 1, idx));
    const lvlDef = LEVELS[app.levelIndex];
    app.state = Engine.createState(lvlDef);
    app.walkQueue = [];
    app.particles = [];
    app.lastTickSecond = null;
    app.noticeText = null;
    app.noticeTimer = 0;
    syncVisualsImmediate();
    computeMetrics();

    const isEsc = lvlDef.tier === 'escalation';
    const isHoriz = lvlDef.tier === 'horizontal';
    const isVert = lvlDef.tier === 'vertical';
    const isGates = lvlDef.tier === 'gates';
    const isTimed = lvlDef.tier === 'timed';
    const isMoves = lvlDef.tier === 'moves';
    dom.roomPill.textContent = String(lvlDef.id).padStart(2, '0');
    dom.roomPill.classList.toggle('is-escalation', isEsc);
    dom.roomPill.classList.toggle('is-horizontal', isHoriz);
    dom.roomPill.classList.toggle('is-vertical', isVert);
    dom.roomPill.classList.toggle('is-gates', isGates);
    dom.roomPill.classList.toggle('is-timed', isTimed);
    dom.roomPill.classList.toggle('is-moves', isMoves);
    dom.roomTitle.textContent = lvlDef.title;
    dom.roomLesson.textContent = lvlDef.lesson;
    dom.legendZones.hidden = !app.state.level.hasZones;
    dom.legendSwitch.hidden = app.state.level.switches.length === 0 && app.state.level.barriers.length === 0;
    const hasGate = app.state.blockers.some((b) => b.kind === 'gate');
    const hasSentinel = app.state.blockers.some((b) => b.kind !== 'gate');
    dom.legendGate.hidden = !hasGate;
    dom.legendBlocker.hidden = !hasSentinel;
    dom.resultCard.classList.remove('is-fail');
    dom.completeOverlay.hidden = true;

    buildLevelStrip();
    updateTimerUI();
    updateHUD();
  }

  function computeMetrics() {
    const rect = dom.canvasWrap.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (dom.canvas.width !== Math.floor(w * dpr) || dom.canvas.height !== Math.floor(h * dpr)) {
      dom.canvas.width = Math.floor(w * dpr);
      dom.canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    app.viewW = w;
    app.viewH = h;

    if (!app.state) return;
    const padX = Math.max(22, Math.min(44, w * 0.05));
    const padY = Math.max(22, Math.min(40, h * 0.06));
    const tileW = (w - padX * 2) / app.state.level.width;
    const tileH = (h - padY * 2) / app.state.level.height;
    app.tile = Math.max(30, Math.min(82, Math.floor(Math.min(tileW, tileH))));
    const boardW = app.state.level.width * app.tile;
    const boardH = app.state.level.height * app.tile;
    app.originX = Math.round((w - boardW) / 2);
    app.originY = Math.round((h - boardH) / 2);
  }

  function spawnParticles(gridX, gridY, kind, dx = 0, dy = 0) {
    if (reducedMotion) return;
    const cx = app.originX + (gridX + 0.5) * app.tile;
    const cy = app.originY + (gridY + 0.5) * app.tile;
    const count = kind === 'goal' ? 16 : kind === 'deadlock' ? 10 : 7;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = kind === 'goal' ? 50 + Math.random() * 85 : 28 + Math.random() * 48;
      let vx = Math.cos(angle) * speed;
      let vy = Math.sin(angle) * speed;
      if (kind === 'dust') {
        vx = -dx * (22 + Math.random() * 34) + (Math.random() - 0.5) * 32;
        vy = -dy * (22 + Math.random() * 34) + (Math.random() - 0.5) * 32;
      }
      app.particles.push({
        x: cx + (kind === 'dust' ? -dx * app.tile * 0.35 : 0),
        y: cy + (kind === 'dust' ? -dy * app.tile * 0.35 : 0),
        vx,
        vy,
        life: 0,
        maxLife: kind === 'goal' ? 0.58 + Math.random() * 0.25 : 0.34 + Math.random() * 0.18,
        size: kind === 'goal' ? 3 + Math.random() * 3 : 2.5 + Math.random() * 2.5,
        color:
          kind === 'goal'
            ? '#6ff2c5'
            : kind === 'deadlock'
              ? '#ff8c78'
              : '#dcf6ff',
      });
    }
  }

  function performMove(dx, dy, cancelWalk = true) {
    if (cancelWalk) app.walkQueue = [];
    const res = Engine.tryMove(app.state, dx, dy);
    if (!res.moved) {
      if (res.reason === 'wall' || res.reason === 'box' || res.reason === 'blocker' || res.reason === 'barrier' || res.reason === 'axis_locked') {
        app.bumpOffset = { x: dx, y: dy, timer: 0.14 };
        sound.playBump();
        if (res.reason === 'barrier') {
          app.noticeText = 'Barrier raised — step on the diamond switch to flip pathways open.';
          app.noticeTimer = 2.0;
          updateHUD();
        } else if (res.reason === 'blocker') {
          const isOnlyGates = app.state.blockers.every((b) => b.kind === 'gate');
          app.noticeText = isOnlyGates
            ? 'Gate closed — wait a moment for the sliding stone to clear the lane.'
            : 'Blocker in the way — wait for the rail to clear.';
          app.noticeTimer = 1.9;
          updateHUD();
        } else if (res.reason === 'axis_locked') {
          app.noticeText = app.state.level.pushAxis === 'vertical'
            ? 'This ice block only slides up and down — walk around to push vertically.'
            : 'This ice block only slides left and right — walk around to push sideways.';
          app.noticeTimer = 2.1;
          updateHUD();
        }
      }
      return false;
    }

    if (res.pushed) {
      const vb = app.visualBoxes.get(res.pushedBox.id);
      if (vb) vb.pulse = 1;
      spawnParticles(res.pushedBox.toX, res.pushedBox.toY, 'dust', dx, dy);

      if (res.pushedBox.landedOnGoal) {
        spawnParticles(res.pushedBox.toX, res.pushedBox.toY, 'goal');
        sound.playGoal();
      } else if (res.pushedBox.landedOnWrongGoal && !res.newDeadlock) {
        spawnParticles(res.pushedBox.toX, res.pushedBox.toY, 'deadlock');
        sound.playDeadlock();
      } else {
        sound.playPush();
      }

      if (res.newDeadlock) {
        spawnParticles(res.pushedBox.toX, res.pushedBox.toY, 'deadlock');
        sound.playDeadlock();
      }

      if (res.toggledPhase) {
        sound.playSwitch();
        spawnParticles(app.state.player.x, app.state.player.y, 'dust', 0, 0);
      }
      if (res.solved) {
        handleSolved();
      } else if (res.failed === 'moves') {
        handleFailed('moves');
      }
    } else {
      if (res.toggledPhase) {
        sound.playSwitch();
        spawnParticles(app.state.player.x, app.state.player.y, 'dust', 0, 0);
      } else {
        sound.playStep();
      }
      if (res.failed === 'moves') {
        handleFailed('moves');
      }
    }

    updateHUD();
    return true;
  }

  function handleSolved() {
    const lvlDef = app.state.level.def;
    app.completed.add(lvlDef.id);
    saveCompleted();
    buildLevelStrip();
    sound.playComplete();

    const isLast = app.levelIndex === LEVELS.length - 1;
    dom.resultCard.classList.remove('is-fail');
    dom.completeBadge.textContent = isLast ? 'Course Complete' : 'Room Cleared';
    dom.completeTitle.textContent = isLast ? 'All Rooms Conquered' : lvlDef.title + ' Cleared';
    const extraNote = app.state.timeLimit !== null
      ? ` with ${app.state.timeLeft.toFixed(1)}s left`
      : app.state.moveLimit !== null
        ? ` (${app.state.movesLeft} move${app.state.movesLeft === 1 ? '' : 's'} to spare)`
        : ' — no rush, nice control';
    dom.completeSummary.textContent =
      `Placed in ${app.state.pushes} push${app.state.pushes === 1 ? '' : 'es'} and ${app.state.steps} step${app.state.steps === 1 ? '' : 's'}${extraNote}.`;
    dom.btnReplay.hidden = false;
    dom.btnReplay.textContent = 'Replay';
    dom.btnNext.textContent = isLast ? 'Back to Room 01' : 'Next Room';
    dom.completeOverlay.hidden = false;
  }

  function handleFailed(reason) {
    app.walkQueue = [];
    dom.resultCard.classList.add('is-fail');
    if (reason === 'hit') {
      spawnParticles(app.state.player.x, app.state.player.y, 'deadlock');
      sound.playHit();
      dom.completeBadge.textContent = 'Tagged';
      dom.completeTitle.textContent = 'Caught by a Blocker';
      dom.completeSummary.textContent = 'Read the pulsing arrow on the next rail tile and slip past between beats.';
      dom.btnReplay.textContent = 'Room 01';
    } else if (reason === 'moves') {
      sound.playTimeout();
      dom.completeBadge.textContent = 'Out of Moves';
      dom.completeTitle.textContent = 'Move Budget Spent';
      dom.completeSummary.textContent = `Placed ${app.state.onGoalCount}/${app.state.level.goals.size} blocks within ${app.state.moveLimit} moves. Undo (Z) to trim wasted steps or retry.`;
      dom.btnReplay.textContent = 'Undo (Z)';
    } else {
      sound.playTimeout();
      dom.completeBadge.textContent = "Time's Up";
      dom.completeTitle.textContent = 'Out of Time';
      dom.completeSummary.textContent = `Placed ${app.state.onGoalCount}/${app.state.level.goals.size} blocks before the clock hit zero. Plan safe lanes and retry.`;
      dom.btnReplay.textContent = 'Room 01';
    }
    dom.btnReplay.hidden = false;
    dom.btnNext.textContent = 'Retry (R)';
    dom.completeOverlay.hidden = false;
    updateTimerUI();
    updateHUD();
  }

  function doUndo() {
    app.walkQueue = [];
    if (Engine.undo(app.state)) {
      dom.resultCard.classList.remove('is-fail');
      dom.completeOverlay.hidden = true;
      sound.playUndo();
      updateHUD();
    } else if (app.state.lastEvent && app.state.lastEvent.type === 'undo_blocked') {
      sound.playBump();
      app.noticeText = 'Cannot undo while a blocker occupies that tile.';
      app.noticeTimer = 1.8;
      updateHUD();
    }
  }

  function doReset() {
    app.walkQueue = [];
    if (Engine.reset(app.state)) {
      dom.resultCard.classList.remove('is-fail');
      dom.completeOverlay.hidden = true;
      app.lastTickSecond = null;
      app.noticeText = null;
      app.noticeTimer = 0;
      syncVisualsImmediate();
      sound.playUndo();
      updateTimerUI();
      updateHUD();
    }
  }

  function updateTimerUI() {
    const hasTimer = app.state.timeLimit !== null;
    dom.statTimerWrap.hidden = !hasTimer;
    dom.timerBar.hidden = !hasTimer;
    if (!hasTimer) return;

    const left = Math.max(0, app.state.timeLeft);
    const ratio = left / app.state.timeLimit;
    const isUrgent = left <= 6;
    const isWarn = !isUrgent && left <= 12;

    dom.statTime.textContent = app.state.timerActive
      ? (left < 10 ? left.toFixed(1) + 's' : Math.ceil(left) + 's')
      : Math.ceil(left) + 's';
    dom.statTimerWrap.classList.toggle('is-warn', isWarn);
    dom.statTimerWrap.classList.toggle('is-urgent', isUrgent);
    dom.timerBar.classList.toggle('is-warn', isWarn);
    dom.timerBar.classList.toggle('is-urgent', isUrgent);
    dom.timerBarFill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(2)}%`;
  }

  function toggleDangerZones() {
    app.showDangerZones = !app.showDangerZones;
    dom.btnZones.setAttribute('aria-pressed', String(app.showDangerZones));
    updateHUD();
  }

  function toggleSound() {
    const muted = sound.toggleMute();
    dom.btnSound.setAttribute('aria-pressed', String(!muted));
    dom.iconSoundOn.hidden = muted;
    dom.iconSoundOff.hidden = !muted;
  }

  function updateHUD() {
    const total = app.state.level.goals.size;
    dom.statPlaced.textContent = `${app.state.onGoalCount}/${total}`;
    dom.statPushes.textContent = String(app.state.pushes);
    dom.statSteps.textContent = String(app.state.steps);
    const hasMoves = app.state.moveLimit !== null;
    dom.statMovesWrap.hidden = !hasMoves;
    if (hasMoves) {
      dom.statMovesLeft.textContent = String(app.state.movesLeft);
      dom.statMovesWrap.classList.toggle('is-warn', app.state.movesLeft <= 6 && app.state.movesLeft > 3);
      dom.statMovesWrap.classList.toggle('is-urgent', app.state.movesLeft <= 3);
    }
    dom.btnUndo.disabled = (app.state.failed && app.state.failed !== 'moves') || app.state.history.length === 0;
    dom.btnReset.disabled =
      app.state.steps === 0 &&
      !app.state.solved &&
      !app.state.failed &&
      (app.state.timeLimit === null || app.state.timeLeft === app.state.timeLimit);

    const dl = Engine.getPrimaryDeadlock(app.state);
    dom.statusBanner.classList.remove('is-stuck', 'is-good');
    dom.btnBannerUndo.hidden = true;

    if (app.state.solved) {
      dom.statusBanner.classList.add('is-good');
      dom.statusBadge.textContent = 'Solved';
      dom.statusText.textContent = 'Every ice block rests safely on a pedestal.';
    } else if (app.state.failed === 'hit') {
      dom.statusBanner.classList.add('is-stuck');
      dom.statusBadge.textContent = 'Tagged';
      dom.statusText.textContent = 'Caught by a moving blocker. Press R or Enter to retry.';
    } else if (app.state.failed === 'moves') {
      dom.statusBanner.classList.add('is-stuck');
      dom.statusBadge.textContent = 'No Moves';
      dom.statusText.textContent = 'Move budget spent. Press Z to step back or R to retry.';
      dom.btnBannerUndo.hidden = false;
    } else if (app.state.failed === 'timeout') {
      dom.statusBanner.classList.add('is-stuck');
      dom.statusBadge.textContent = "Time's Up";
      dom.statusText.textContent = 'The countdown expired. Press R or Enter to retry.';
    } else if (dl) {
      dom.statusBanner.classList.add('is-stuck');
      dom.statusBadge.textContent = dl.badge;
      dom.statusText.textContent = dl.message;
      dom.btnBannerUndo.hidden = app.state.history.length === 0;
    } else if (app.state.wrongZoneCount > 0) {
      dom.statusBanner.classList.add('is-stuck');
      dom.statusBadge.textContent = 'Wrong Zone';
      dom.statusText.textContent = 'A block rests on another block’s target zone — push it to its matching shape or press Z.';
      dom.btnBannerUndo.hidden = app.state.history.length === 0;
    } else if (app.noticeText && app.noticeTimer > 0) {
      dom.statusBadge.textContent = 'Hold';
      dom.statusText.textContent = app.noticeText;
    } else if (app.state.onGoalCount > 0) {
      dom.statusBanner.classList.add('is-good');
      dom.statusBadge.textContent = 'Nice';
      const left = total - app.state.onGoalCount;
      dom.statusText.textContent = `${left} ice block${left === 1 ? '' : 's'} remaining. Watch corners and bare walls.`;
    } else if (app.state.timeLimit !== null) {
      dom.statusBadge.textContent = app.state.timerActive ? 'Timed' : 'Ready';
      const prepHint = app.state.blockers.length > 0
        ? 'Watch the patrol rails.'
        : 'Plan safe lanes before pushing.';
      dom.statusText.textContent = app.state.timerActive
        ? app.state.level.def.stuckTip
        : `Clock (${app.state.timeLimit}s) starts on your first move. ${prepHint}`;
    } else if (app.state.moveLimit !== null) {
      dom.statusBadge.textContent = `${app.state.movesLeft} Left`;
      dom.statusText.textContent = app.state.level.def.stuckTip;
    } else {
      dom.statusBadge.textContent = 'No Timer';
      dom.statusText.textContent = app.state.level.def.stuckTip;
    }
  }

  // ---------- Pathfinding for calm click-to-walk on empty tiles ----------
  function findWalkPath(targetX, targetY) {
    const start = app.state.player;
    const targetK = Engine.key(targetX, targetY);
    if (!app.state.level.floors.has(targetK)) return null;
    if (app.state.boxes.some((b) => b.x === targetX && b.y === targetY)) return null;
    if (Engine.hasBlockerAt(app.state, targetX, targetY)) return null;
    if (Engine.isBarrierRaised(app.state, targetX, targetY)) return null;
    if (start.x === targetX && start.y === targetY) return null;

    const blocked = new Set([
      ...app.state.boxes.map((b) => Engine.key(b.x, b.y)),
      ...app.state.blockers.map((blk) => Engine.key(blk.x, blk.y)),
      ...app.state.level.barriers
        .filter((bar) => Engine.isBarrierRaised(app.state, bar.x, bar.y))
        .map((bar) => Engine.key(bar.x, bar.y)),
    ]);
    const queue = [{ x: start.x, y: start.y }];
    const cameFrom = new Map();
    const startK = Engine.key(start.x, start.y);
    cameFrom.set(startK, null);

    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur.x === targetX && cur.y === targetY) break;
      for (const d of Engine.DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        const nk = Engine.key(nx, ny);
        if (!app.state.level.floors.has(nk) || blocked.has(nk) || cameFrom.has(nk)) continue;
        cameFrom.set(nk, { x: cur.x, y: cur.y, dx: d.dx, dy: d.dy });
        queue.push({ x: nx, y: ny });
      }
    }

    if (!cameFrom.has(targetK)) return null;
    const steps = [];
    let k = targetK;
    while (true) {
      const prev = cameFrom.get(k);
      if (!prev) break;
      steps.push({ dx: prev.dx, dy: prev.dy });
      k = Engine.key(prev.x, prev.y);
    }
    steps.reverse();
    return steps;
  }

  function pointerToTile(clientX, clientY) {
    const rect = dom.canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    const gx = Math.floor((lx - app.originX) / app.tile);
    const gy = Math.floor((ly - app.originY) / app.tile);
    if (gx < 0 || gy < 0 || gx >= app.state.level.width || gy >= app.state.level.height) {
      return null;
    }
    return { x: gx, y: gy };
  }

  // ---------- Rendering ----------
  function roundedRectPath(x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function drawFloorTile(x, y, t, gx, gy) {
    const isAlt = (gx + gy) % 2 === 0;
    const g = ctx.createLinearGradient(x, y, x + t, y + t);
    if (isAlt) {
      g.addColorStop(0, '#d8eef7');
      g.addColorStop(1, '#c3e2ef');
    } else {
      g.addColorStop(0, '#cfe8f3');
      g.addColorStop(1, '#badbe9');
    }
    ctx.fillStyle = g;
    ctx.fillRect(x, y, t, t);

    // Subtle crisp tile bevel seam
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, t - 1, t - 1);

    ctx.strokeStyle = 'rgba(56, 108, 138, 0.14)';
    ctx.beginPath();
    ctx.moveTo(x + 1, y + t - 0.5);
    ctx.lineTo(x + t - 0.5, y + t - 0.5);
    ctx.lineTo(x + t - 0.5, y + 1);
    ctx.stroke();

    // Subtle diagonal frost shimmer line on alternate tiles
    if ((gx * 3 + gy * 5) % 4 === 0) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x + t * 0.22, y + t * 0.32);
      ctx.lineTo(x + t * 0.42, y + t * 0.18);
      ctx.stroke();
    }
  }

  function drawDangerHatch(x, y, t, reason, prominent) {
    ctx.save();
    roundedRectPath(x + 3, y + 3, t - 6, t - 6, Math.max(4, t * 0.12));
    ctx.clip();

    if (prominent) {
      ctx.fillStyle = reason === 'corner'
        ? 'rgba(235, 90, 74, 0.18)'
        : 'rgba(238, 148, 62, 0.14)';
      ctx.fillRect(x, y, t, t);

      ctx.strokeStyle = reason === 'corner'
        ? 'rgba(218, 74, 58, 0.38)'
        : 'rgba(212, 128, 45, 0.32)';
      ctx.lineWidth = 2;
      const step = Math.max(9, t * 0.2);
      for (let i = -t; i < t * 2; i += step) {
        ctx.beginPath();
        ctx.moveTo(x + i, y);
        ctx.lineTo(x + i - t, y + t);
        ctx.stroke();
      }
    } else {
      // Whisper-subtle frosted corner warning mark on corner alcoves even before toggling lens
      if (reason === 'corner') {
        ctx.fillStyle = 'rgba(220, 110, 90, 0.08)';
        ctx.fillRect(x, y, t, t);
      }
    }
    ctx.restore();

    if (prominent && reason === 'corner') {
      // Subtle small amber-coral corner diamond marker
      ctx.save();
      const cx = x + t / 2;
      const cy = y + t / 2;
      const r = Math.max(3, t * 0.08);
      ctx.fillStyle = 'rgba(212, 74, 58, 0.55)';
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function drawRestrictedBrackets(x, y, t) {
    // Subtle corner brackets marking safe-but-tight 1-tile corridors & restricted pockets
    const pad = Math.max(4, t * 0.11);
    const len = Math.max(5, t * 0.14);
    ctx.save();
    ctx.fillStyle = 'rgba(42, 98, 134, 0.07)';
    roundedRectPath(x + 3, y + 3, t - 6, t - 6, Math.max(4, t * 0.1));
    ctx.fill();
    ctx.strokeStyle = 'rgba(38, 108, 148, 0.34)';
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    // top-left
    ctx.moveTo(x + pad, y + pad + len); ctx.lineTo(x + pad, y + pad); ctx.lineTo(x + pad + len, y + pad);
    // top-right
    ctx.moveTo(x + t - pad - len, y + pad); ctx.lineTo(x + t - pad, y + pad); ctx.lineTo(x + t - pad, y + pad + len);
    // bottom-left
    ctx.moveTo(x + pad, y + t - pad - len); ctx.lineTo(x + pad, y + t - pad); ctx.lineTo(x + pad + len, y + t - pad);
    // bottom-right
    ctx.moveTo(x + t - pad - len, y + t - pad); ctx.lineTo(x + t - pad, y + t - pad); ctx.lineTo(x + t - pad, y + t - pad - len);
    ctx.stroke();
    ctx.restore();
  }

  const ZONE_PALETTE = {
    cyan: {
      shape: 'circle',
      topA: '#e8fbff',
      topB: '#6ed5f7',
      topC: '#249ad1',
      skirt: '#18709c',
      emblem: '#0b4766',
      ring: 'rgba(36, 166, 224, 0.92)',
      fill: 'rgba(36, 166, 224, 0.17)',
      glow: 'rgba(72, 202, 250, ',
    },
    amber: {
      shape: 'diamond',
      topA: '#fff8e2',
      topB: '#ffd076',
      topC: '#e8982c',
      skirt: '#b86b14',
      emblem: '#663604',
      ring: 'rgba(232, 152, 44, 0.94)',
      fill: 'rgba(247, 179, 91, 0.2)',
      glow: 'rgba(247, 179, 91, ',
    },
    violet: {
      shape: 'triangle',
      topA: '#f5eeff',
      topB: '#c9a6ff',
      topC: '#8b63e8',
      skirt: '#5e3db5',
      emblem: '#341c72',
      ring: 'rgba(139, 99, 232, 0.92)',
      fill: 'rgba(148, 112, 238, 0.19)',
      glow: 'rgba(166, 134, 248, ',
    },
    rose: {
      shape: 'square',
      topA: '#ffedf5',
      topB: '#ff9ec8',
      topC: '#dc5b94',
      skirt: '#a63668',
      emblem: '#5e1435',
      ring: 'rgba(220, 91, 148, 0.92)',
      fill: 'rgba(232, 112, 166, 0.19)',
      glow: 'rgba(244, 130, 182, ',
    },
  };

  function drawZoneShape(cx, cy, r, shape, fill, stroke, lineWidth) {
    ctx.save();
    ctx.beginPath();
    if (shape === 'circle') {
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    } else if (shape === 'diamond') {
      ctx.moveTo(cx, cy - r * 1.12);
      ctx.lineTo(cx + r * 1.12, cy);
      ctx.lineTo(cx, cy + r * 1.12);
      ctx.lineTo(cx - r * 1.12, cy);
      ctx.closePath();
    } else if (shape === 'square') {
      const s = r * 0.88;
      ctx.rect(cx - s, cy - s, s * 2, s * 2);
    } else {
      ctx.moveTo(cx, cy - r * 1.08);
      ctx.lineTo(cx + r * 1.08, cy + r * 0.88);
      ctx.lineTo(cx - r * 1.08, cy + r * 0.88);
      ctx.closePath();
    }
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth || 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  function getHighlightedZone() {
    if (!app.state.level.hasZones || app.state.solved) return null;
    if (app.hoverTile) {
      const hoveredBox = app.state.boxes.find(
        (b) => b.x === app.hoverTile.x && b.y === app.hoverTile.y
      );
      if (hoveredBox && hoveredBox.zone) return hoveredBox.zone;
    }
    // Otherwise highlight the zone of any block directly adjacent to the player
    for (const d of Engine.DIRS) {
      const adj = app.state.boxes.find(
        (b) => b.x === app.state.player.x + d.dx && b.y === app.state.player.y + d.dy
      );
      if (adj && adj.zone && !Engine.isGoalMatch(app.state.level, adj)) return adj.zone;
    }
    return null;
  }

  function drawPedestal(x, y, t, occupied, zoneName, matched, highlighted) {
    const cx = x + t / 2;
    const cy = y + t / 2;
    const pulse = 0.5 + 0.5 * Math.sin(app.time * (highlighted ? 6 : 3.1));
    const zPal = zoneName ? ZONE_PALETTE[zoneName] : null;
    const isGood = occupied && matched;
    const isMismatch = occupied && !matched;

    // Outer recessed aura
    const glowR = t * (isGood ? 0.44 : highlighted ? 0.45 + pulse * 0.06 : 0.36 + pulse * 0.05);
    const glow = ctx.createRadialGradient(cx, cy, t * 0.08, cx, cy, glowR);
    if (isGood) {
      glow.addColorStop(0, 'rgba(82, 229, 180, 0.44)');
      glow.addColorStop(1, 'rgba(82, 229, 180, 0)');
    } else if (isMismatch) {
      glow.addColorStop(0, `rgba(255, 136, 72, ${0.32 + pulse * 0.16})`);
      glow.addColorStop(1, 'rgba(255, 136, 72, 0)');
    } else if (zPal) {
      glow.addColorStop(0, `${zPal.glow}${0.28 + pulse * 0.14})`);
      glow.addColorStop(1, `${zPal.glow}0)`);
    } else {
      glow.addColorStop(0, `rgba(247, 179, 91, ${0.28 + pulse * 0.14})`);
      glow.addColorStop(1, 'rgba(247, 179, 91, 0)');
    }
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Recessed octagonal target ring
    const pad = t * 0.15;
    roundedRectPath(x + pad, y + pad, t - pad * 2, t - pad * 2, t * 0.22);
    ctx.fillStyle = isGood
      ? 'rgba(26, 108, 86, 0.24)'
      : isMismatch
        ? 'rgba(218, 92, 32, 0.2)'
        : zPal
          ? zPal.fill
          : 'rgba(130, 80, 22, 0.14)';
    ctx.fill();
    ctx.strokeStyle = isGood
      ? 'rgba(40, 196, 146, 0.9)'
      : isMismatch
        ? 'rgba(240, 114, 48, 0.95)'
        : zPal
          ? zPal.ring
          : 'rgba(222, 138, 38, 0.85)';
    ctx.lineWidth = Math.max(2, t * 0.044);
    ctx.stroke();

    // Inner emblem (shape-coded for colorblind clarity!)
    if (!occupied) {
      if (zPal) {
        drawZoneShape(cx, cy, t * (highlighted ? 0.165 : 0.145), zPal.shape, zPal.fill, zPal.ring, Math.max(1.8, t * (highlighted ? 0.046 : 0.036)));
        if (highlighted) {
          roundedRectPath(x + pad - 3, y + pad - 3, t - (pad - 3) * 2, t - (pad - 3) * 2, t * 0.25);
          ctx.strokeStyle = `${zPal.glow}${0.55 + pulse * 0.38})`;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }
      } else {
        const dr = t * 0.13;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = `rgba(222, 138, 38, ${0.62 + pulse * 0.3})`;
        ctx.lineWidth = Math.max(1.5, t * 0.032);
        ctx.strokeRect(-dr, -dr, dr * 2, dr * 2);
        ctx.fillStyle = 'rgba(247, 179, 91, 0.28)';
        ctx.fillRect(-dr, -dr, dr * 2, dr * 2);
        ctx.restore();
      }
    }
  }

  function drawWallTile(x, y, t, gx, gy) {
    const level = app.state.level;
    const southOpen = !level.walls.has(Engine.key(gx, gy + 1));

    // Base stone block shadow on south floor
    if (southOpen) {
      ctx.fillStyle = 'rgba(16, 38, 58, 0.28)';
      ctx.fillRect(x, y + t, t, Math.max(5, t * 0.14));
    }

    // Main slate body
    const faceH = southOpen ? t * 0.22 : 0;
    const topH = t - faceH;

    // Top snow-dusted slate cap
    const topGrad = ctx.createLinearGradient(x, y, x, y + topH);
    topGrad.addColorStop(0, '#3a556e');
    topGrad.addColorStop(1, '#263d52');
    ctx.fillStyle = topGrad;
    ctx.fillRect(x, y, t, t);

    // Subtle inset bevel on top face
    const inset = Math.max(3, Math.floor(t * 0.07));
    roundedRectPath(x + inset, y + inset, t - inset * 2, topH - inset * 1.4, Math.max(4, t * 0.1));
    ctx.fillStyle = '#334e67';
    ctx.fill();
    ctx.strokeStyle = 'rgba(182, 222, 245, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Soft snow rim along top edge of exposed wall
    if (!level.walls.has(Engine.key(gx, gy - 1))) {
      ctx.fillStyle = 'rgba(218, 240, 252, 0.34)';
      ctx.fillRect(x + 2, y + 1, t - 4, Math.max(3, t * 0.07));
    }

    // Exposed vertical front cliff face
    if (southOpen) {
      const cliffGrad = ctx.createLinearGradient(x, y + topH, x, y + t);
      cliffGrad.addColorStop(0, '#1e3245');
      cliffGrad.addColorStop(1, '#122130');
      ctx.fillStyle = cliffGrad;
      ctx.fillRect(x, y + topH, t, faceH);
      ctx.fillStyle = 'rgba(190, 232, 255, 0.2)';
      ctx.fillRect(x, y + topH, t, 1.5);
    }

    // Brick seam accent
    ctx.strokeStyle = 'rgba(10, 22, 34, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, t - 1, t - 1);
  }

  function drawIceBlock(box, vx, vy, t, pulse) {
    const onGoal = Engine.isGoalMatch(app.state.level, box);
    const onWrongZone = Engine.isWrongZone(app.state.level, box);
    const stuckReason = app.state.stuck.get(box.id) || null;
    const zPal = box.zone ? ZONE_PALETTE[box.zone] : null;

    const px = app.originX + vx * t;
    const py = app.originY + vy * t;
    const scale = 1 + pulse * 0.055;
    const pad = t * 0.1;
    const w = (t - pad * 2) * scale;
    const h = (t - pad * 2) * scale;
    const bx = px + (t - w) / 2;
    const by = py + (t - h) / 2 - t * 0.025;
    const r = Math.max(6, t * 0.16);

    // Contact shadow on ice floor
    ctx.save();
    ctx.fillStyle = stuckReason
      ? 'rgba(120, 32, 24, 0.34)'
      : onGoal
        ? 'rgba(16, 98, 72, 0.32)'
        : 'rgba(18, 62, 92, 0.28)';
    roundedRectPath(bx + 2, by + t * 0.08, w, h, r);
    ctx.fill();

    // Lower translucent skirt (gives crisp 3D cube thickness)
    const skirtH = Math.max(6, t * 0.12);
    roundedRectPath(bx, by + h - skirtH * 1.4, w, skirtH * 1.4 + 2, r);
    if (stuckReason) {
      ctx.fillStyle = '#c85c4f';
    } else if (onGoal) {
      ctx.fillStyle = '#1f9e76';
    } else if (zPal) {
      ctx.fillStyle = zPal.skirt;
    } else {
      ctx.fillStyle = '#2d93c4';
    }
    ctx.fill();

    // Main crystalline top cube body
    const bodyGrad = ctx.createLinearGradient(bx, by, bx + w, by + h);
    if (stuckReason) {
      bodyGrad.addColorStop(0, '#ffe4de');
      bodyGrad.addColorStop(0.45, '#ffa79a');
      bodyGrad.addColorStop(1, '#e86f60');
    } else if (onGoal) {
      bodyGrad.addColorStop(0, '#e6fff5');
      bodyGrad.addColorStop(0.45, '#7deecb');
      bodyGrad.addColorStop(1, '#2dbf92');
    } else if (zPal) {
      bodyGrad.addColorStop(0, zPal.topA);
      bodyGrad.addColorStop(0.45, zPal.topB);
      bodyGrad.addColorStop(1, zPal.topC);
    } else {
      bodyGrad.addColorStop(0, '#f2fcff');
      bodyGrad.addColorStop(0.42, '#9ce8ff');
      bodyGrad.addColorStop(1, '#4dbde8');
    }
    roundedRectPath(bx, by, w, h - skirtH * 0.4, r);
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Crisp rim highlight
    ctx.strokeStyle = stuckReason
      ? 'rgba(255, 224, 218, 0.92)'
      : onGoal
        ? 'rgba(232, 255, 247, 0.95)'
        : 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = Math.max(1.5, t * 0.032);
    ctx.stroke();

    // Diagonal internal ice refraction facets
    ctx.save();
    roundedRectPath(bx + 2, by + 2, w - 4, h - skirtH * 0.4 - 4, Math.max(4, r - 2));
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.beginPath();
    ctx.moveTo(bx + w * 0.08, by);
    ctx.lineTo(bx + w * 0.42, by);
    ctx.lineTo(bx + w * 0.08, by + h * 0.52);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.beginPath();
    ctx.moveTo(bx + w * 0.55, by + h);
    ctx.lineTo(bx + w * 0.92, by + h * 0.36);
    ctx.lineTo(bx + w * 0.98, by + h * 0.52);
    ctx.lineTo(bx + w * 0.72, by + h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Inner beveled window square
    const iw = w * 0.56;
    const ih = (h - skirtH * 0.4) * 0.52;
    roundedRectPath(bx + (w - iw) / 2, by + (h - skirtH * 0.4 - ih) / 2, iw, ih, Math.max(4, r * 0.45));
    ctx.strokeStyle = stuckReason
      ? 'rgba(130, 32, 22, 0.35)'
      : onGoal
        ? 'rgba(10, 96, 68, 0.28)'
        : 'rgba(22, 108, 152, 0.26)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Status emblem centered inside block: checkmark when placed, padlock when permanently stuck
    const cx = bx + w / 2;
    const cy = by + (h - skirtH * 0.4) / 2;
    if (onGoal) {
      ctx.strokeStyle = '#074431';
      ctx.lineWidth = Math.max(2.4, t * 0.055);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - t * 0.11, cy + t * 0.01);
      ctx.lineTo(cx - t * 0.03, cy + t * 0.09);
      ctx.lineTo(cx + t * 0.12, cy - t * 0.08);
      ctx.stroke();
    } else if (stuckReason) {
      // Gentle coral-pulse lock icon
      const s = t * 0.11;
      ctx.fillStyle = '#6f1d14';
      ctx.strokeStyle = '#6f1d14';
      ctx.lineWidth = Math.max(2, t * 0.036);
      ctx.beginPath();
      ctx.arc(cx, cy - s * 0.45, s * 0.58, Math.PI, 0);
      ctx.stroke();
      roundedRectPath(cx - s * 0.9, cy - s * 0.35, s * 1.8, s * 1.35, 3);
      ctx.fill();
      ctx.fillStyle = '#ffe5e0';
      ctx.beginPath();
      ctx.arc(cx, cy + s * 0.3, Math.max(1.8, s * 0.24), 0, Math.PI * 2);
      ctx.fill();

      // Coral outer halo pulse
      const halo = 0.55 + 0.35 * Math.sin(app.time * 5.2);
      roundedRectPath(bx - 3, by - 3, w + 6, h - skirtH * 0.4 + 6, r + 3);
      ctx.strokeStyle = `rgba(255, 118, 102, ${halo})`;
      ctx.lineWidth = 2.4;
      ctx.stroke();
    } else if (app.state.level.pushAxis === 'horizontal' || app.state.level.pushAxis === 'vertical') {
      // Engraved directional chevrons showing single-axis movement
      const isH = app.state.level.pushAxis === 'horizontal';
      const arrowSpan = t * 0.16;
      const tip = t * 0.085;
      ctx.strokeStyle = isH ? 'rgba(18, 92, 134, 0.78)' : 'rgba(66, 52, 136, 0.78)';
      ctx.lineWidth = Math.max(2, t * 0.042);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      if (isH) {
        ctx.moveTo(cx - arrowSpan + 1, cy);
        ctx.lineTo(cx + arrowSpan - 1, cy);
        ctx.moveTo(cx - arrowSpan + tip, cy - tip * 0.75);
        ctx.lineTo(cx - arrowSpan, cy);
        ctx.lineTo(cx - arrowSpan + tip, cy + tip * 0.75);
        ctx.moveTo(cx + arrowSpan - tip, cy - tip * 0.75);
        ctx.lineTo(cx + arrowSpan, cy);
        ctx.lineTo(cx + arrowSpan - tip, cy + tip * 0.75);
      } else {
        ctx.moveTo(cx, cy - arrowSpan + 1);
        ctx.lineTo(cx, cy + arrowSpan - 1);
        ctx.moveTo(cx - tip * 0.75, cy - arrowSpan + tip);
        ctx.lineTo(cx, cy - arrowSpan);
        ctx.lineTo(cx + tip * 0.75, cy - arrowSpan + tip);
        ctx.moveTo(cx - tip * 0.75, cy + arrowSpan - tip);
        ctx.lineTo(cx, cy + arrowSpan);
        ctx.lineTo(cx + tip * 0.75, cy + arrowSpan - tip);
      }
      ctx.stroke();
    } else if (zPal) {
      drawZoneShape(cx, cy, t * 0.13, zPal.shape, zPal.emblem, 'rgba(255,255,255,0.6)', 1.4);
      if (onWrongZone) {
        const halo = 0.5 + 0.4 * Math.sin(app.time * 5.2);
        roundedRectPath(bx - 3, by - 3, w + 6, h - skirtH * 0.4 + 6, r + 3);
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = `rgba(255, 138, 66, ${halo})`;
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    ctx.restore();
  }

  function drawPlayer(vx, vy, t) {
    const bumpMag = app.bumpOffset.timer > 0 ? Math.sin((app.bumpOffset.timer / 0.14) * Math.PI) * 0.16 : 0;
    const cx = app.originX + (vx + 0.5 + app.bumpOffset.x * bumpMag) * t;
    const cy = app.originY + (vy + 0.5 + app.bumpOffset.y * bumpMag) * t;
    const bob = reducedMotion ? 0 : Math.sin(app.time * 4.2) * (t * 0.02);
    const facing = app.state.facing;

    // Ground shadow
    ctx.fillStyle = 'rgba(18, 52, 78, 0.28)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + t * 0.28, t * 0.24, t * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(cx, cy + bob);

    // Warm terracotta-coral parka body (complements cool glacier ice!)
    const coatR = t * 0.24;
    ctx.fillStyle = '#e86f4c';
    ctx.beginPath();
    ctx.arc(0, t * 0.06, coatR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#9e3e24';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Cream scarf tail pointing slightly behind movement
    ctx.fillStyle = '#ffeec9';
    ctx.beginPath();
    ctx.ellipse(-facing.dx * t * 0.18, -t * 0.02 - facing.dy * t * 0.05, t * 0.12, t * 0.065, facing.dx * 0.3, 0, Math.PI * 2);
    ctx.fill();

    // Head
    const headR = t * 0.19;
    ctx.fillStyle = '#ffe1c6';
    ctx.beginPath();
    ctx.arc(0, -t * 0.11, headR, 0, Math.PI * 2);
    ctx.fill();

    // Navy knit beanie hat
    ctx.fillStyle = '#1b3550';
    ctx.beginPath();
    ctx.arc(0, -t * 0.14, headR * 1.03, Math.PI * 1.02, -0.02);
    ctx.closePath();
    ctx.fill();

    // Beanie trim band
    ctx.fillStyle = '#f7d279';
    roundedRectPath(-headR * 0.98, -t * 0.17, headR * 1.96, Math.max(4, t * 0.06), 3);
    ctx.fill();

    // Pom-pom
    ctx.fillStyle = '#edf7ff';
    ctx.beginPath();
    ctx.arc(0, -t * 0.34, Math.max(3.5, t * 0.065), 0, Math.PI * 2);
    ctx.fill();

    // Directional eyes
    const eyeX = facing.dx * t * 0.065;
    const eyeY = -t * 0.09 + facing.dy * t * 0.035;
    ctx.fillStyle = '#152536';
    ctx.beginPath();
    ctx.arc(eyeX - t * 0.055, eyeY, Math.max(1.8, t * 0.03), 0, Math.PI * 2);
    ctx.arc(eyeX + t * 0.055, eyeY, Math.max(1.8, t * 0.03), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawGuides(t) {
    const guides = app.state.level.def.guides || [];
    if (!guides.length || app.state.pushes > 0 || app.state.solved) return;

    const pulse = 0.45 + 0.35 * Math.sin(app.time * 3.8);
    for (const g of guides) {
      const fx = app.originX + (g.from[0] + 0.5) * t;
      const fy = app.originY + (g.from[1] + 0.5) * t;
      const tx = app.originX + (g.to[0] + 0.5) * t;
      const ty = app.originY + (g.to[1] + 0.5) * t;
      const dx = Math.sign(tx - fx);
      const dy = Math.sign(ty - fy);

      ctx.save();
      ctx.strokeStyle = `rgba(18, 128, 178, ${pulse * 0.7})`;
      ctx.lineWidth = Math.max(2, t * 0.04);
      ctx.setLineDash([t * 0.1, t * 0.08]);
      ctx.lineDashOffset = -app.time * 24;
      ctx.beginPath();
      ctx.moveTo(fx + dx * t * 0.35, fy + dy * t * 0.35);
      ctx.lineTo(tx - dx * t * 0.32, ty - dy * t * 0.32);
      ctx.stroke();
      ctx.setLineDash([]);

      // Small arrow tip toward goal
      const ax = tx - dx * t * 0.28;
      const ay = ty - dy * t * 0.28;
      const sz = t * 0.1;
      ctx.fillStyle = `rgba(18, 128, 178, ${pulse})`;
      ctx.beginPath();
      ctx.moveTo(ax + dx * sz * 0.7, ay + dy * sz * 0.7);
      ctx.lineTo(ax - dx * sz * 0.5 - dy * sz * 0.7, ay - dy * sz * 0.5 + dx * sz * 0.7);
      ctx.lineTo(ax - dx * sz * 0.5 + dy * sz * 0.7, ay - dy * sz * 0.5 - dx * sz * 0.7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function drawPushPreviews(t) {
    if (app.state.solved) return;
    const pulse = 0.55 + 0.35 * Math.sin(app.time * 4.2);

    for (const d of Engine.DIRS) {
      const preview = Engine.previewPush(app.state, d.dx, d.dy);
      if (!preview || preview.blocked) continue;

      const tx = app.originX + preview.toX * t;
      const ty = app.originY + preview.toY * t;
      const pad = t * 0.14;

      ctx.save();
      roundedRectPath(tx + pad, ty + pad, t - pad * 2, t - pad * 2, Math.max(5, t * 0.16));
      if (preview.wouldDeadlock) {
        ctx.fillStyle = `rgba(255, 110, 92, ${0.14 + pulse * 0.1})`;
        ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = `rgba(235, 78, 60, ${0.72 + pulse * 0.25})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.setLineDash([]);

        // Small warning '!' centered inside destination preview
        const cx = tx + t / 2;
        const cy = ty + t / 2;
        ctx.fillStyle = 'rgba(180, 42, 28, 0.88)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(7, t * 0.13), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff3f0';
        ctx.font = `800 ${Math.max(9, Math.round(t * 0.16))}px "Inter", "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', cx, cy + 0.5);
      } else if (preview.landsOnWrongGoal) {
        ctx.fillStyle = `rgba(247, 148, 52, ${0.14 + pulse * 0.1})`;
        ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = `rgba(235, 118, 38, ${0.76 + pulse * 0.22})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.setLineDash([]);

        const cx = tx + t / 2;
        const cy = ty + t / 2;
        ctx.fillStyle = 'rgba(202, 92, 18, 0.9)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(7, t * 0.13), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff8ef';
        ctx.font = `800 ${Math.max(9, Math.round(t * 0.16))}px "Inter", "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('?', cx, cy + 0.5);
      } else if (preview.landsOnGoal) {
        ctx.fillStyle = `rgba(54, 212, 160, ${0.12 + pulse * 0.1})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(38, 198, 146, ${0.72 + pulse * 0.25})`;
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Crisp emerald checkmark hint
        const cx = tx + t / 2;
        const cy = ty + t / 2;
        ctx.strokeStyle = 'rgba(12, 128, 92, 0.9)';
        ctx.lineWidth = Math.max(2, t * 0.045);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - t * 0.1, cy + t * 0.01);
        ctx.lineTo(cx - t * 0.025, cy + t * 0.085);
        ctx.lineTo(cx + t * 0.11, cy - t * 0.075);
        ctx.stroke();
      } else if (app.showDangerZones) {
        ctx.fillStyle = 'rgba(56, 162, 214, 0.08)';
        ctx.fill();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(30, 128, 180, 0.58)';
        ctx.lineWidth = 1.9;
        ctx.stroke();
        ctx.setLineDash([]);

        // Safe-direction arrow pointing in push direction
        const cx = tx + t / 2;
        const cy = ty + t / 2;
        const sz = t * 0.11;
        ctx.strokeStyle = 'rgba(20, 118, 168, 0.72)';
        ctx.lineWidth = Math.max(2, t * 0.04);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - d.dx * sz * 0.7, cy - d.dy * sz * 0.7);
        ctx.lineTo(cx + d.dx * sz * 0.7, cy + d.dy * sz * 0.7);
        ctx.moveTo(cx + d.dx * sz * 0.1 - d.dy * sz * 0.65, cy + d.dy * sz * 0.1 + d.dx * sz * 0.65);
        ctx.lineTo(cx + d.dx * sz * 0.7, cy + d.dy * sz * 0.7);
        ctx.lineTo(cx + d.dx * sz * 0.1 + d.dy * sz * 0.65, cy + d.dy * sz * 0.1 - d.dx * sz * 0.65);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawAxisGrooves(t) {
    const axis = app.state.level.pushAxis;
    if (axis !== 'horizontal' && axis !== 'vertical') return;
    const { level } = app.state;
    ctx.save();
    ctx.strokeStyle = axis === 'horizontal' ? 'rgba(32, 128, 174, 0.18)' : 'rgba(92, 72, 174, 0.18)';
    ctx.lineWidth = Math.max(2, t * 0.055);
    ctx.lineCap = 'round';

    if (axis === 'horizontal') {
      for (let y = 0; y < level.height; y++) {
        let hasGoal = false;
        for (let x = 0; x < level.width; x++) {
          if (level.goals.has(Engine.key(x, y))) {
            hasGoal = true;
            break;
          }
        }
        if (!hasGoal) continue;
        for (let x = 0; x < level.width; x++) {
          const k = Engine.key(x, y);
          if (!level.floors.has(k) || level.deadSquares.has(k)) continue;
          const py = app.originY + (y + 0.5) * t;
          const leftConn = level.floors.has(Engine.key(x - 1, y)) && !level.deadSquares.has(Engine.key(x - 1, y));
          const rightConn = level.floors.has(Engine.key(x + 1, y)) && !level.deadSquares.has(Engine.key(x + 1, y));
          if (!leftConn && !rightConn) continue;
          const sx = app.originX + (leftConn ? x : x + 0.25) * t;
          const ex = app.originX + (rightConn ? x + 1 : x + 0.75) * t;
          ctx.beginPath();
          ctx.moveTo(sx, py - t * 0.12);
          ctx.lineTo(ex, py - t * 0.12);
          ctx.moveTo(sx, py + t * 0.12);
          ctx.lineTo(ex, py + t * 0.12);
          ctx.stroke();
        }
      }
    } else {
      for (let x = 0; x < level.width; x++) {
        let hasGoal = false;
        for (let y = 0; y < level.height; y++) {
          if (level.goals.has(Engine.key(x, y))) {
            hasGoal = true;
            break;
          }
        }
        if (!hasGoal) continue;
        for (let y = 0; y < level.height; y++) {
          const k = Engine.key(x, y);
          if (!level.floors.has(k) || level.deadSquares.has(k)) continue;
          const px = app.originX + (x + 0.5) * t;
          const upConn = level.floors.has(Engine.key(x, y - 1)) && !level.deadSquares.has(Engine.key(x, y - 1));
          const downConn = level.floors.has(Engine.key(x, y + 1)) && !level.deadSquares.has(Engine.key(x, y + 1));
          if (!upConn && !downConn) continue;
          const sy = app.originY + (upConn ? y : y + 0.25) * t;
          const ey = app.originY + (downConn ? y + 1 : y + 0.75) * t;
          ctx.beginPath();
          ctx.moveTo(px - t * 0.12, sy);
          ctx.lineTo(px - t * 0.12, ey);
          ctx.moveTo(px + t * 0.12, sy);
          ctx.lineTo(px + t * 0.12, ey);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function drawDeadlockLinks(t) {
    if (app.state.stuck.size < 2) return;
    const pulse = 0.55 + 0.35 * Math.sin(app.time * 5.2);
    ctx.save();
    for (let i = 0; i < app.state.boxes.length; i++) {
      const a = app.state.boxes[i];
      const ra = app.state.stuck.get(a.id);
      if (ra !== 'wall_pair' && ra !== 'cluster') continue;
      for (let j = i + 1; j < app.state.boxes.length; j++) {
        const b = app.state.boxes[j];
        const rb = app.state.stuck.get(b.id);
        if (rb !== 'wall_pair' && rb !== 'cluster') continue;
        if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) !== 1) continue;
        const va = app.visualBoxes.get(a.id) || a;
        const vb = app.visualBoxes.get(b.id) || b;
        const ax = app.originX + (va.x + 0.5) * t;
        const ay = app.originY + (va.y + 0.5) * t;
        const bx = app.originX + (vb.x + 0.5) * t;
        const by = app.originY + (vb.y + 0.5) * t;
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;

        ctx.strokeStyle = `rgba(255, 118, 98, ${0.72 * pulse + 0.25})`;
        ctx.lineWidth = Math.max(4, t * 0.085);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        // Central clasp diamond showing mutually jammed pair
        const r = Math.max(4.5, t * 0.085);
        ctx.fillStyle = '#6f1d14';
        ctx.strokeStyle = '#ffded8';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(mx, my - r);
        ctx.lineTo(mx + r, my);
        ctx.lineTo(mx, my + r);
        ctx.lineTo(mx - r, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawCallouts(t) {
    if (!app.showDangerZones) return;
    const callouts = app.state.level.def.calloutCells || [];
    const compact = t < 62;
    for (const c of callouts) {
      const occupied =
        (app.state.player.x === c.x && app.state.player.y === c.y) ||
        app.state.boxes.some((b) => b.x === c.x && b.y === c.y);
      if (occupied) continue;
      const compactMap = {
        'Corner trap': 'Trap',
        'Bare wall': 'Dead wall',
        'Keep apart': 'No pair',
        'Overshoot trap': 'Trap',
        'Dead end': 'Stuck',
      };
      const label = compact ? (compactMap[c.label] || c.label) : c.label;
      const cx = app.originX + (c.x + 0.5) * t;
      const cy = app.originY + (c.y + 0.5) * t;
      ctx.save();
      ctx.font = `700 ${Math.max(9, Math.round(t * 0.14))}px "Inter", "Segoe UI", system-ui, sans-serif`;
      const metrics = ctx.measureText(label);
      const maxPw = t - 6;
      const pw = Math.min(maxPw, metrics.width + 10);
      const ph = Math.max(15, t * 0.24);
      roundedRectPath(cx - pw / 2, cy - ph / 2, pw, ph, ph / 2);
      ctx.fillStyle = 'rgba(14, 26, 39, 0.86)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 166, 118, 0.72)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ffe9d4';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, cy + 0.5, maxPw - 6);
      ctx.restore();
    }
  }

  function drawHover(t) {
    if (!app.hoverTile || app.state.solved) return;
    const { x, y } = app.hoverTile;
    const k = Engine.key(x, y);
    if (!app.state.level.floors.has(k)) return;
    ctx.save();
    roundedRectPath(
      app.originX + x * t + 3,
      app.originY + y * t + 3,
      t - 6,
      t - 6,
      Math.max(5, t * 0.14)
    );
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  function drawBlockerTracks(t) {
    for (const blk of app.state.blockers) {
      const path = blk.path;
      if (path.length < 2) continue;

      ctx.save();
      // Subtle recessed rail line joining patrol centers
      ctx.strokeStyle = 'rgba(130, 52, 46, 0.36)';
      ctx.lineWidth = Math.max(4, t * 0.11);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      path.forEach((pt, idx) => {
        const px = app.originX + (pt.x + 0.5) * t;
        const py = app.originY + (pt.y + 0.5) * t;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = blk.kind === 'gate' ? 'rgba(130, 212, 245, 0.5)' : 'rgba(255, 174, 128, 0.42)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      // End bumper dots
      for (const end of [path[0], path[path.length - 1]]) {
        const ex = app.originX + (end.x + 0.5) * t;
        const ey = app.originY + (end.y + 0.5) * t;
        ctx.fillStyle = blk.kind === 'gate' ? 'rgba(42, 112, 152, 0.58)' : 'rgba(148, 52, 44, 0.52)';
        ctx.beginPath();
        ctx.arc(ex, ey, Math.max(3.2, t * 0.068), 0, Math.PI * 2);
        ctx.fill();
      }

      // Telegraph warning pulse on the next tile during final 40% of tick
      if (blk.progress > 0.58 && !app.state.solved && !app.state.failed) {
        const strength = (blk.progress - 0.58) / 0.42;
        const nx = app.originX + blk.nextX * t;
        const ny = app.originY + blk.nextY * t;
        const pad = t * 0.15;
        roundedRectPath(nx + pad, ny + pad, t - pad * 2, t - pad * 2, Math.max(5, t * 0.15));
        ctx.fillStyle = blk.kind === 'gate'
          ? `rgba(76, 178, 224, ${0.08 + strength * 0.16})`
          : `rgba(244, 102, 72, ${0.08 + strength * 0.18})`;
        ctx.fill();
        ctx.strokeStyle = blk.kind === 'gate'
          ? `rgba(112, 210, 248, ${0.35 + strength * 0.5})`
          : `rgba(255, 138, 92, ${0.35 + strength * 0.55})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawBlocker(blk, vx, vy, t, pulse) {
    const isGate = blk.kind === 'gate';
    const px = app.originX + vx * t;
    const py = app.originY + vy * t;
    const scale = 1 + pulse * 0.06;
    const pad = t * (isGate ? 0.1 : 0.12);
    const w = (t - pad * 2) * scale;
    const h = (t - pad * 2) * scale;
    const bx = px + (t - w) / 2;
    const by = py + (t - h) / 2 - t * 0.02;
    const r = Math.max(isGate ? 6 : 7, t * (isGate ? 0.14 : 0.19));
    const dx = Math.sign(blk.nextX - blk.x);
    const dy = Math.sign(blk.nextY - blk.y);

    ctx.save();
    // Ground shadow
    ctx.fillStyle = isGate ? 'rgba(12, 28, 44, 0.34)' : 'rgba(20, 8, 8, 0.36)';
    roundedRectPath(bx + 2, by + t * 0.08, w, h, r);
    ctx.fill();

    // Brushed steel-cyan sliding gate vs. armored obsidian-crimson sentinel
    const bodyGrad = ctx.createLinearGradient(bx, by, bx + w, by + h);
    if (isGate) {
      bodyGrad.addColorStop(0, '#5f7c94');
      bodyGrad.addColorStop(0.5, '#3b5369');
      bodyGrad.addColorStop(1, '#25384a');
    } else {
      bodyGrad.addColorStop(0, '#5a3137');
      bodyGrad.addColorStop(0.5, '#3b1e26');
      bodyGrad.addColorStop(1, '#241117');
    }
    roundedRectPath(bx, by, w, h, r);
    ctx.fillStyle = bodyGrad;
    ctx.fill();
    ctx.strokeStyle = isGate ? '#9be0ff' : '#ff986c';
    ctx.lineWidth = Math.max(1.8, t * 0.036);
    ctx.stroke();

    // Inner plate
    const inset = w * 0.16;
    roundedRectPath(bx + inset, by + inset, w - inset * 2, h - inset * 2, Math.max(4, r * 0.55));
    ctx.fillStyle = isGate ? '#2f4659' : '#4c262e';
    ctx.fill();

    // Glowing directional visor arrow showing exact direction of travel
    const cx = bx + w / 2;
    const cy = by + h / 2;
    const sz = t * 0.16;
    ctx.fillStyle = isGate ? '#b5ecff' : '#ffbc72';
    ctx.shadowColor = isGate ? 'rgba(92, 204, 248, 0.78)' : 'rgba(255, 130, 68, 0.85)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    if (dx !== 0 || dy !== 0) {
      ctx.moveTo(cx + dx * sz * 0.85, cy + dy * sz * 0.85);
      ctx.lineTo(cx - dx * sz * 0.65 - dy * sz * 0.72, cy - dy * sz * 0.65 + dx * sz * 0.72);
      ctx.lineTo(cx - dx * sz * 0.65 + dy * sz * 0.72, cy - dy * sz * 0.65 - dx * sz * 0.72);
    } else {
      ctx.arc(cx, cy, sz * 0.45, 0, Math.PI * 2);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawParticles() {
    for (const p of app.particles) {
      const alpha = 1 - p.life / p.maxLife;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawSwitchesAndBarriers(t) {
    const { level } = app.state;
    const pulse = 0.55 + 0.35 * Math.sin(app.time * 4.2);

    // Floor diamond switches
    for (const sw of level.switches) {
      const cx = app.originX + (sw.x + 0.5) * t;
      const cy = app.originY + (sw.y + 0.5) * t;
      const r = t * 0.24;
      const isPhase1 = app.state.phase === 1;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      roundedRectPath(-r, -r, r * 2, r * 2, Math.max(3, t * 0.06));
      ctx.fillStyle = isPhase1 ? 'rgba(245, 185, 71, 0.28)' : 'rgba(43, 217, 192, 0.28)';
      ctx.fill();
      ctx.strokeStyle = isPhase1 ? '#f5b947' : '#2bd9c0';
      ctx.lineWidth = Math.max(2, t * 0.048);
      ctx.stroke();

      const ir = r * 0.45;
      ctx.fillStyle = isPhase1 ? `rgba(255, 224, 148, ${0.7 + pulse * 0.25})` : `rgba(148, 250, 232, ${0.7 + pulse * 0.25})`;
      ctx.fillRect(-ir, -ir, ir * 2, ir * 2);
      ctx.restore();
    }

    // Retractable floor barriers (phase 0 = teal solid, phase 1 = amber solid)
    for (const bar of level.barriers) {
      const px = app.originX + bar.x * t;
      const py = app.originY + bar.y * t;
      const raised = Engine.isBarrierRaised(app.state, bar.x, bar.y);
      const isAmber = bar.phase === 1;
      const pad = t * 0.09;

      ctx.save();
      if (raised) {
        roundedRectPath(px + pad, py + pad + 2, t - pad * 2, t - pad * 2, Math.max(5, t * 0.14));
        ctx.fillStyle = 'rgba(12, 24, 38, 0.34)';
        ctx.fill();

        const g = ctx.createLinearGradient(px, py, px + t, py + t);
        if (isAmber) {
          g.addColorStop(0, '#ffd480');
          g.addColorStop(1, '#c87818');
        } else {
          g.addColorStop(0, '#72f0dc');
          g.addColorStop(1, '#188f7e');
        }
        roundedRectPath(px + pad, py + pad, t - pad * 2, t - pad * 2, Math.max(5, t * 0.14));
        ctx.fillStyle = g;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = Math.max(1.8, t * 0.036);
        ctx.stroke();

        // Cross-bars signaling locked pathway
        ctx.strokeStyle = isAmber ? 'rgba(92, 48, 6, 0.65)' : 'rgba(8, 64, 56, 0.65)';
        ctx.lineWidth = Math.max(2, t * 0.045);
        ctx.beginPath();
        ctx.moveTo(px + t * 0.28, py + t * 0.28);
        ctx.lineTo(px + t * 0.72, py + t * 0.72);
        ctx.moveTo(px + t * 0.72, py + t * 0.28);
        ctx.lineTo(px + t * 0.28, py + t * 0.72);
        ctx.stroke();
      } else {
        // Recessed open-pathway frame showing it will rise on switch flip
        ctx.setLineDash([4, 4]);
        roundedRectPath(px + pad + 2, py + pad + 2, t - (pad + 2) * 2, t - (pad + 2) * 2, Math.max(4, t * 0.12));
        ctx.fillStyle = isAmber ? 'rgba(245, 185, 71, 0.11)' : 'rgba(43, 217, 192, 0.11)';
        ctx.fill();
        ctx.strokeStyle = isAmber ? 'rgba(214, 146, 36, 0.62)' : 'rgba(28, 168, 148, 0.62)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  function render() {
    ctx.clearRect(0, 0, app.viewW, app.viewH);
    const level = app.state.level;
    const t = app.tile;

    // Soft ambient frame shadow under entire board
    const boardW = level.width * t;
    const boardH = level.height * t;
    ctx.save();
    ctx.fillStyle = 'rgba(4, 10, 18, 0.55)';
    roundedRectPath(app.originX - 4, app.originY + 8, boardW + 8, boardH + 8, 12);
    ctx.fill();
    ctx.restore();

    // Pass 1: floors, danger zones, pedestals
    const activeZone = getHighlightedZone();
    for (let y = 0; y < level.height; y++) {
      for (let x = 0; x < level.width; x++) {
        const k = Engine.key(x, y);
        const px = app.originX + x * t;
        const py = app.originY + y * t;
        if (level.floors.has(k)) {
          drawFloorTile(px, py, t, x, y);
          if (level.deadSquares.has(k)) {
            drawDangerHatch(px, py, t, level.deadReasons.get(k), app.showDangerZones);
          } else if (app.showDangerZones && level.restrictedSquares && level.restrictedSquares.has(k)) {
            drawRestrictedBrackets(px, py, t);
          }
          if (level.goals.has(k)) {
            const boxOn = app.state.boxes.find((b) => b.x === x && b.y === y);
            const zoneName = level.hasZones ? level.goalZones.get(k) || null : null;
            const matched = boxOn ? Engine.isGoalMatch(level, boxOn) : false;
            const highlighted = Boolean(activeZone && zoneName === activeZone);
            drawPedestal(px, py, t, Boolean(boxOn), zoneName, matched, highlighted);
          }
        }
      }
    }

    drawSwitchesAndBarriers(t);
    drawAxisGrooves(t);
    drawBlockerTracks(t);
    drawGuides(t);
    drawPushPreviews(t);
    drawHover(t);

    // Pass 2: depth-sorted row rendering so walls, ice blocks, blockers, and player stack cleanly in 3/4 view
    for (let y = 0; y < level.height; y++) {
      for (let x = 0; x < level.width; x++) {
        if (level.walls.has(Engine.key(x, y))) {
          drawWallTile(app.originX + x * t, app.originY + y * t, t, x, y);
        }
      }
      for (const box of app.state.boxes) {
        const vb = app.visualBoxes.get(box.id) || { x: box.x, y: box.y, pulse: 0 };
        if (Math.round(vb.y) === y) {
          drawIceBlock(box, vb.x, vb.y, t, vb.pulse);
        }
      }
      for (const blk of app.state.blockers) {
        const vbl = app.visualBlockers.get(blk.id) || { x: blk.x, y: blk.y, pulse: 0 };
        if (Math.round(vbl.y) === y) {
          drawBlocker(blk, vbl.x, vbl.y, t, vbl.pulse);
        }
      }
      if (Math.round(app.visualPlayer.y) === y) {
        drawPlayer(app.visualPlayer.x, app.visualPlayer.y, t);
      }
    }

    drawDeadlockLinks(t);
    drawCallouts(t);
    drawParticles();
  }

  function tick(now) {
    const dt = Math.min(0.05, (now - app.lastFrame) / 1000 || 0.016);
    app.lastFrame = now;
    app.time += dt;

    // Step moving blockers & countdown timer
    const tickRes = Engine.stepTime(app.state, dt);
    if (tickRes.bouncedIds.length > 0) {
      for (const id of tickRes.bouncedIds) {
        const vbl = app.visualBlockers.get(id);
        if (vbl) vbl.pulse = 0.85;
      }
    }
    if (tickRes.hit) {
      handleFailed('hit');
    } else if (tickRes.timeout) {
      handleFailed('timeout');
    } else if (app.state.timeLimit !== null) {
      updateTimerUI();
      if (app.state.timerActive && app.state.timeLeft <= 5 && app.state.timeLeft > 0) {
        const sec = Math.ceil(app.state.timeLeft);
        if (sec !== app.lastTickSecond) {
          app.lastTickSecond = sec;
          sound.playTick();
        }
      }
    }

    if (app.noticeTimer > 0) {
      app.noticeTimer = Math.max(0, app.noticeTimer - dt);
      if (app.noticeTimer === 0 && app.noticeText) {
        app.noticeText = null;
        updateHUD();
      }
    }

    // Smoothly ease player, ice blocks, and moving blockers (instant if reduced motion)
    const speed = reducedMotion ? 1 : Math.min(1, dt * 18);
    app.visualPlayer.x += (app.state.player.x - app.visualPlayer.x) * speed;
    app.visualPlayer.y += (app.state.player.y - app.visualPlayer.y) * speed;
    for (const box of app.state.boxes) {
      let vb = app.visualBoxes.get(box.id);
      if (!vb) {
        vb = { x: box.x, y: box.y, pulse: 0 };
        app.visualBoxes.set(box.id, vb);
      }
      vb.x += (box.x - vb.x) * speed;
      vb.y += (box.y - vb.y) * speed;
      if (vb.pulse > 0) vb.pulse = Math.max(0, vb.pulse - dt * 5.2);
    }
    const blkSpeed = reducedMotion ? 1 : Math.min(1, dt * 14);
    for (const blk of app.state.blockers) {
      let vbl = app.visualBlockers.get(blk.id);
      if (!vbl) {
        vbl = { x: blk.x, y: blk.y, pulse: 0 };
        app.visualBlockers.set(blk.id, vbl);
      }
      vbl.x += (blk.x - vbl.x) * blkSpeed;
      vbl.y += (blk.y - vbl.y) * blkSpeed;
      if (vbl.pulse > 0) vbl.pulse = Math.max(0, vbl.pulse - dt * 4.5);
    }

    if (app.bumpOffset.timer > 0) {
      app.bumpOffset.timer = Math.max(0, app.bumpOffset.timer - dt);
    }

    // Drain click-to-walk queue smoothly
    if (app.walkQueue.length > 0) {
      app.walkCooldown -= dt;
      if (app.walkCooldown <= 0) {
        const next = app.walkQueue.shift();
        const ok = performMove(next.dx, next.dy, false);
        app.walkCooldown = ok ? 0.085 : 0;
        if (!ok) app.walkQueue = [];
      }
    }

    // Update particles
    for (let i = app.particles.length - 1; i >= 0; i--) {
      const p = app.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        app.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.92;
      p.vy *= 0.92;
    }

    render();
    requestAnimationFrame(tick);
  }

  // ---------- Input Wiring ----------
  window.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
      e.preventDefault();
    }

    if (app.state.solved && (key === 'enter' || key === ' ')) {
      loadLevel((app.levelIndex + 1) % LEVELS.length);
      return;
    }
    if (app.state.failed && (key === 'enter' || key === ' ')) {
      doReset();
      return;
    }

    switch (key) {
      case 'arrowup':
      case 'w':
        performMove(0, -1);
        break;
      case 'arrowdown':
      case 's':
        performMove(0, 1);
        break;
      case 'arrowleft':
      case 'a':
        performMove(-1, 0);
        break;
      case 'arrowright':
      case 'd':
        performMove(1, 0);
        break;
      case 'z':
      case 'backspace':
        e.preventDefault();
        doUndo();
        break;
      case 'r':
        doReset();
        break;
      case 'h':
        toggleDangerZones();
        break;
      case 'm':
        toggleSound();
        break;
      case ']':
      case 'n':
        loadLevel((app.levelIndex + 1) % LEVELS.length);
        break;
      case '[':
      case 'p':
        loadLevel((app.levelIndex - 1 + LEVELS.length) % LEVELS.length);
        break;
    }
  });

  // Pointer click: adjacent tile steps/pushes directly; non-adjacent empty floor walks via BFS
  let touchStart = null;
  dom.canvas.addEventListener('pointermove', (e) => {
    app.hoverTile = pointerToTile(e.clientX, e.clientY);
  });
  dom.canvas.addEventListener('pointerleave', () => {
    app.hoverTile = null;
  });
  dom.canvas.addEventListener('pointerdown', (e) => {
    touchStart = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  dom.canvas.addEventListener('pointerup', (e) => {
    if (!touchStart) return;
    const dxPx = e.clientX - touchStart.x;
    const dyPx = e.clientY - touchStart.y;
    const dist = Math.hypot(dxPx, dyPx);
    touchStart = null;

    if (dist > 26) {
      // Swipe gesture
      if (Math.abs(dxPx) > Math.abs(dyPx)) {
        performMove(Math.sign(dxPx), 0);
      } else {
        performMove(0, Math.sign(dyPx));
      }
      return;
    }

    if (app.state.solved || app.state.failed) return;
    const tile = pointerToTile(e.clientX, e.clientY);
    if (!tile) return;

    const dx = tile.x - app.state.player.x;
    const dy = tile.y - app.state.player.y;
    if (Math.abs(dx) + Math.abs(dy) === 1) {
      performMove(dx, dy);
    } else {
      const path = findWalkPath(tile.x, tile.y);
      if (path && path.length > 0) {
        app.walkQueue = path;
        app.walkCooldown = 0;
      }
    }
  });

  // D-pad buttons for compact touch devices
  document.querySelectorAll('.dpad-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.dataset.dir;
      if (dir === 'up') performMove(0, -1);
      if (dir === 'down') performMove(0, 1);
      if (dir === 'left') performMove(-1, 0);
      if (dir === 'right') performMove(1, 0);
    });
  });

  dom.btnUndo.addEventListener('click', doUndo);
  dom.btnBannerUndo.addEventListener('click', doUndo);
  dom.btnReset.addEventListener('click', doReset);
  dom.btnZones.addEventListener('click', toggleDangerZones);
  dom.btnSound.addEventListener('click', toggleSound);
  dom.btnReplay.addEventListener('click', () => {
    if (app.state.failed === 'moves') {
      doUndo();
    } else if (app.state.failed) {
      loadLevel(0);
    } else {
      dom.completeOverlay.hidden = true;
      doReset();
    }
  });
  dom.btnNext.addEventListener('click', () => {
    if (app.state.failed) {
      doReset();
    } else {
      loadLevel((app.levelIndex + 1) % LEVELS.length);
    }
  });

  // Resize observer keeps board crisp and centered on any viewport
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => computeMetrics()).observe(dom.canvasWrap);
  }
  window.addEventListener('resize', () => computeMetrics());

  // Boot straight into Room 01 — no modal gate, zero time pressure
  loadLevel(0);
  app.lastFrame = performance.now();
  requestAnimationFrame(tick);
})();
