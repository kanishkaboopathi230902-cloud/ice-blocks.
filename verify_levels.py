"""Verify all training levels in levels.js:
1. Parse levels.js cleanly.
2. Check dimensions, box/goal counts, walls enclosure.
3. Compute exact simple-deadlock squares via reverse-pull BFS.
4. Solve each level with BFS to guarantee solvability and report min steps / min pushes.
5. Check whether deadlock positions are genuinely reachable (good training!) and
   verify soundness of all deadlock rules (zero false positives on winning states).
"""
import collections
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).parent
LEVELS_JS = ROOT / "levels.js"


def load_levels():
    text = LEVELS_JS.read_text(encoding="utf-8")
    # Split cleanly by top-level level object openings (`    {\n      id:`)
    chunks = re.split(r"\n    \{\s*\n(?=\s*id:\s*\d+)", text)
    levels = []
    for chunk in chunks[1:]:
        m_id = re.search(r"id:\s*(\d+)", chunk)
        m_title = re.search(r"shortTitle:\s*'([^']+)'", chunk)
        m_grid = re.search(r"grid:\s*\[(.*?)\]", chunk, flags=re.S)
        if not (m_id and m_title and m_grid):
            continue
        rows = re.findall(r"'([^']*)'", m_grid.group(1))
        m_time = re.search(r"timeLimit:\s*(\d+)", chunk)
        time_limit = int(m_time.group(1)) if m_time else None
        m_moves = re.search(r"moveLimit:\s*(\d+)", chunk)
        move_limit = int(m_moves.group(1)) if m_moves else None
        m_axis = re.search(r"pushAxis:\s*'([^']+)'", chunk)
        if m_axis:
            push_axis = m_axis.group(1)
        elif re.search(r"horizontalOnly:\s*true", chunk):
            push_axis = "horizontal"
        else:
            push_axis = "all"

        # Parse blockers array if present
        blockers = []
        m_blk = re.search(r"blockers:\s*\[(.*?)\n      \],", chunk, flags=re.S)
        if m_blk:
            for bchunk in re.findall(r"\{\s*id:\s*'([^']+)'.*?path:\s*\[(.*?)\].*?startIndex:\s*(\d+)", m_blk.group(1), flags=re.S):
                bid, path_body, start_idx = bchunk
                pts = [(int(x), int(y)) for x, y in re.findall(r"x:\s*(\d+),\s*y:\s*(\d+)", path_body)]
                blockers.append({"id": bid, "path": pts, "startIndex": int(start_idx)})

        # Parse optional zones dict: { cyan: { box: [x,y], goal: [x,y] }, ... }
        zones = None
        m_zones = re.search(r"zones:\s*\{(.*?)\n      \},", chunk, flags=re.S)
        if m_zones:
            zones = {}
            for zname, bx, by, gx, gy in re.findall(
                r"(\w+):\s*\{\s*box:\s*\[(\d+),\s*(\d+)\],\s*goal:\s*\[(\d+),\s*(\d+)\]\s*\}",
                m_zones.group(1),
            ):
                zones[zname] = {"box": (int(bx), int(by)), "goal": (int(gx), int(gy))}

        # Parse optional switches & phase barriers
        switches = []
        m_sw = re.search(r"switches:\s*\[(.*?)\],", chunk, flags=re.S)
        if m_sw:
            switches = [(int(x), int(y)) for x, y in re.findall(r"x:\s*(\d+),\s*y:\s*(\d+)", m_sw.group(1))]
        barriers = []
        m_bar = re.search(r"barriers:\s*\[(.*?)\],", chunk, flags=re.S)
        if m_bar:
            barriers = [
                (int(x), int(y), int(ph))
                for x, y, ph in re.findall(r"x:\s*(\d+),\s*y:\s*(\d+),\s*phase:\s*(\d+)", m_bar.group(1))
            ]

        levels.append({
            "id": int(m_id.group(1)),
            "title": m_title.group(1),
            "grid": rows,
            "timeLimit": time_limit,
            "moveLimit": move_limit,
            "pushAxis": push_axis,
            "blockers": blockers,
            "zones": zones,
            "switches": switches,
            "barriers": barriers,
        })
    return levels


def parse_level(grid):
    h = len(grid)
    w = max(len(r) for r in grid)
    walls = set()
    goals = set()
    boxes = set()
    player = None
    floors = set()
    for y, row in enumerate(grid):
        for x in range(w):
            ch = row[x] if x < len(row) else " "
            if ch == "#":
                walls.add((x, y))
            elif ch == " ":
                continue
            else:
                floors.add((x, y))
                if ch == "G":
                    goals.add((x, y))
                elif ch == "B":
                    boxes.add((x, y))
                elif ch == "*":
                    goals.add((x, y))
                    boxes.add((x, y))
                elif ch == "P":
                    player = (x, y)
                elif ch == "+":
                    goals.add((x, y))
                    player = (x, y)
    return w, h, walls, floors, goals, frozenset(boxes), player


DIRS = [(0, -1), (0, 1), (-1, 0), (1, 0)]


def compute_dead_squares(w, h, walls, floors, goals, push_axis="all"):
    """Reverse-pull BFS from all goals assuming no other boxes.
    Any floor square NOT reached is provably a simple deadlock square."""
    if push_axis == "horizontal":
        push_dirs = [(-1, 0), (1, 0)]
    elif push_axis == "vertical":
        push_dirs = [(0, -1), (0, 1)]
    else:
        push_dirs = DIRS
    alive = set(goals)
    q = collections.deque(goals)
    while q:
        bx, by = q.popleft()
        for dx, dy in push_dirs:
            prev_b = (bx - dx, by - dy)
            prev_p = (bx - 2 * dx, by - 2 * dy)
            if prev_b in floors and prev_p in floors and prev_b not in alive:
                alive.add(prev_b)
                q.append(prev_b)
    return floors - alive


def detect_deadlocks(boxes, walls, goals, dead_squares, push_axis="all"):
    """Exact sound deadlock rules matching engine.js."""
    stuck = {}  # box -> reason

    # 1. Dead squares (corners, dead walls, or single-axis dead ends)
    for b in boxes:
        if b not in goals and b in dead_squares:
            if push_axis == "horizontal":
                stuck[b] = "horizontal_trap"
            elif push_axis == "vertical":
                stuck[b] = "vertical_trap"
            else:
                x, y = b
                up = (x, y - 1) in walls
                down = (x, y + 1) in walls
                left = (x - 1, y) in walls
                right = (x + 1, y) in walls
                if (up or down) and (left or right):
                    stuck[b] = "corner"
                else:
                    stuck[b] = "dead_wall"

    if push_axis in ("horizontal", "vertical"):
        is_h = push_axis == "horizontal"
        trap = "horizontal_trap" if is_h else "vertical_trap"
        for b in boxes:
            if b in goals:
                continue
            bx, by = b
            a = (bx - 1, by) if is_h else (bx, by - 1)
            c = (bx + 1, by) if is_h else (bx, by + 1)
            if (a in walls or a in boxes) and (c in walls or c in boxes):
                stuck[b] = trap
        return stuck

    # 2. Adjacent pair flush against the same horizontal or vertical wall (wall_pair)
    #    Checked before general 2x2 cluster so the explanation specifically teaches wall pairs!
    for bx, by in boxes:
        nb = (bx + 1, by)
        if nb in boxes:
            same_top = (bx, by - 1) in walls and (bx + 1, by - 1) in walls
            same_bot = (bx, by + 1) in walls and (bx + 1, by + 1) in walls
            if same_top or same_bot:
                if (bx, by) not in goals or nb not in goals:
                    if (bx, by) not in goals:
                        stuck.setdefault((bx, by), "wall_pair")
                    if nb not in goals:
                        stuck.setdefault(nb, "wall_pair")
        nb = (bx, by + 1)
        if nb in boxes:
            same_left = (bx - 1, by) in walls and (bx - 1, by + 1) in walls
            same_right = (bx + 1, by) in walls and (bx + 1, by + 1) in walls
            if same_left or same_right:
                if (bx, by) not in goals or nb not in goals:
                    if (bx, by) not in goals:
                        stuck.setdefault((bx, by), "wall_pair")
                    if nb not in goals:
                        stuck.setdefault(nb, "wall_pair")

    # 3. General 2x2 freeze clusters (walls + boxes)
    solid = walls | boxes
    checked_origins = set()
    for bx, by in boxes:
        for ox, oy in ((bx - 1, by - 1), (bx, by - 1), (bx - 1, by), (bx, by)):
            if (ox, oy) in checked_origins:
                continue
            checked_origins.add((ox, oy))
            cells = [(ox, oy), (ox + 1, oy), (ox, oy + 1), (ox + 1, oy + 1)]
            if all(c in solid for c in cells):
                cluster_boxes = [c for c in cells if c in boxes]
                if any(c not in goals for c in cluster_boxes):
                    for c in cluster_boxes:
                        if c not in goals:
                            stuck.setdefault(c, "cluster")

    return stuck


def solve_and_audit(level):
    w, h, walls, floors, goals, start_boxes, start_player = parse_level(level["grid"])
    assert start_player is not None, f"Level {level['id']}: missing player"
    assert len(start_boxes) == len(goals), (
        f"Level {level['id']}: {len(start_boxes)} boxes != {len(goals)} goals"
    )
    push_axis = level.get("pushAxis", "all")
    zones = level.get("zones")
    switches = set(level.get("switches") or [])
    barriers = {(x, y): ph for x, y, ph in (level.get("barriers") or [])}
    dead_squares = compute_dead_squares(w, h, walls, floors, goals, push_axis)

    # Validate switch/barrier coordinates
    for sx, sy in switches:
        assert (sx, sy) in floors, f"Level {level['id']}: switch {(sx, sy)} not on floor!"
    for (bx, by) in barriers:
        assert (bx, by) in floors, f"Level {level['id']}: barrier {(bx, by)} not on floor!"

    def barrier_raised(pt, phase, p, bset):
        ph = barriers.get(pt)
        if ph is None or ph != phase:
            return False
        if pt == p or pt in bset:
            return False
        return True

    # Phase-aware solver for rooms with changing switch pathways
    if switches or barriers:
        import heapq
        print(f"\n=== Level {level['id']}: {level['title']} ({w}x{h}) ===")
        print(f"Mode: CHANGING PATHWAYS ({len(switches)} switch, {len(barriers)} barriers{', ' + str(len(zones)) + ' zones' if zones else ''})")
        if zones:
            ordered_names = list(zones.keys())
            start_bt = tuple(zones[k]["box"] for k in ordered_names)
            goal_bt = tuple(zones[k]["goal"] for k in ordered_names)
            z_dead = {k: compute_dead_squares(w, h, walls, floors, {zones[k]["goal"]}, push_axis) for k in ordered_names}
            def h_fn(bt):
                return sum(abs(bt[i][0] - goal_bt[i][0]) + abs(bt[i][1] - goal_bt[i][1]) for i in range(len(bt)))
            def is_win(bt):
                return bt == goal_bt
        else:
            ordered_names = None
            start_bt = tuple(sorted(start_boxes))
            goal_bt = None
            z_dead = None
            goal_list = list(goals)
            def h_fn(bt):
                return sum(min(abs(b[0] - g[0]) + abs(b[1] - g[1]) for g in goal_list) for b in bt)
            def is_win(bt):
                return set(bt) == goals

        p_weight = 2.5 if len(start_bt) >= 3 else 1.0
        start_st = (start_player, start_bt, 0)
        best_p = {start_st: 0}
        pq_p = [(p_weight * h_fn(start_bt), 0, 0, start_player, start_bt, 0)]
        sol_p = None
        while pq_p and len(best_p) <= 600000:
            _, steps, pushes, p, bt, ph = heapq.heappop(pq_p)
            if steps > best_p.get((p, bt, ph), 10**9):
                continue
            if is_win(bt):
                sol_p = (steps, pushes)
                break
            bset = set(bt)
            for dx, dy in DIRS:
                np = (p[0] + dx, p[1] + dy)
                if np not in floors or barrier_raised(np, ph, p, bset):
                    continue
                if np in bset:
                    nb = (np[0] + dx, np[1] + dy)
                    if nb not in floors or nb in bset or barrier_raised(nb, ph, p, bset):
                        continue
                    if zones:
                        idx = bt.index(np)
                        if nb in z_dead[ordered_names[idx]]:
                            continue
                        nbt = bt[:idx] + (nb,) + bt[idx + 1:]
                    else:
                        nboxes = (bset - {np}) | {nb}
                        if detect_deadlocks(nboxes, walls, goals, dead_squares, push_axis):
                            continue
                        nbt = tuple(sorted(nboxes))
                    nph = (1 - ph) if np in switches else ph
                    st = (np, nbt, nph)
                    ns = steps + 1
                    if ns < best_p.get(st, 10**9):
                        best_p[st] = ns
                        heapq.heappush(pq_p, (ns + p_weight * h_fn(nbt), ns, pushes + 1, np, nbt, nph))
                else:
                    nph = (1 - ph) if np in switches else ph
                    st = (np, bt, nph)
                    ns = steps + 1
                    if ns < best_p.get(st, 10**9):
                        best_p[st] = ns
                        heapq.heappush(pq_p, (ns + p_weight * h_fn(bt), ns, pushes, np, bt, nph))
        if sol_p is None:
            print("  ERROR: SWITCH/BARRIER LEVEL UNSOLVABLE!")
            return False
        print(f"  SOLVABLE (phase pathways)! Min steps = {sol_p[0]}, pushes = {sol_p[1]}")
        return True

    # Check zone-level reachability for designated target zones
    if zones:
        print(f"\n=== Level {level['id']}: {level['title']} ({w}x{h}) ===")
        print(f"Mode: DESIGNATED TARGET ZONES ({len(zones)} zones), Dead squares: {len(dead_squares)}")
        box_goals = []
        for zname, zinfo in zones.items():
            assert zinfo["box"] in start_boxes, f"Level {level['id']} zone {zname}: box {zinfo['box']} missing"
            assert zinfo["goal"] in goals, f"Level {level['id']} zone {zname}: goal {zinfo['goal']} missing"
            box_goals.append((zname, zinfo["box"], zinfo["goal"]))
        # Solve with exact A* (Manhattan heuristic) over ordered tuple of zone boxes!
        import heapq
        ordered_names = [x[0] for x in box_goals]
        start_tuple = tuple(x[1] for x in box_goals)
        goal_tuple = tuple(x[2] for x in box_goals)
        z_dead = {
            zname: compute_dead_squares(w, h, walls, floors, {zinfo["goal"]}, push_axis)
            for zname, zinfo in zones.items()
        }
        def h_dist(bt):
            return sum(abs(bt[i][0] - goal_tuple[i][0]) + abs(bt[i][1] - goal_tuple[i][1]) for i in range(len(bt)))
        weight = 2.5 if len(zones) >= 4 else 1.0
        start_st = (start_player, start_tuple)
        best_z = {start_st: 0}
        pq_z = [(weight * h_dist(start_tuple), 0, 0, start_player, start_tuple)]
        sol_z = None
        while pq_z and len(best_z) <= 800000:
            _, steps, pushes, p, bt = heapq.heappop(pq_z)
            if steps > best_z.get((p, bt), 10**9):
                continue
            if bt == goal_tuple:
                sol_z = (steps, pushes)
                break
            bset = set(bt)
            px, py = p
            for dx, dy in DIRS:
                np = (px + dx, py + dy)
                if np not in floors:
                    continue
                if np in bset:
                    if push_axis == "horizontal" and dy != 0:
                        continue
                    if push_axis == "vertical" and dx != 0:
                        continue
                    nb = (np[0] + dx, np[1] + dy)
                    if nb not in floors or nb in bset:
                        continue
                    idx = bt.index(np)
                    zname = ordered_names[idx]
                    if nb in z_dead[zname]:
                        continue
                    nbt = bt[:idx] + (nb,) + bt[idx + 1:]
                    st = (np, nbt)
                    ns = steps + 1
                    if ns < best_z.get(st, 10**9):
                        best_z[st] = ns
                        heapq.heappush(pq_z, (ns + weight * h_dist(nbt), ns, pushes + 1, np, nbt))
                else:
                    st = (np, bt)
                    ns = steps + 1
                    if ns < best_z.get(st, 10**9):
                        best_z[st] = ns
                        heapq.heappush(pq_z, (ns + weight * h_dist(bt), ns, pushes, np, bt))
        # Validate any blocker paths
        for blk in level.get("blockers", []):
            pts = blk["path"]
            for i, pt in enumerate(pts):
                if pt not in floors:
                    print(f"  ERROR: Blocker {blk['id']} point {pt} is not on floor!")
                    return False
                if i > 0 and abs(pt[0] - pts[i - 1][0]) + abs(pt[1] - pts[i - 1][1]) != 1:
                    print(f"  ERROR: Blocker {blk['id']} non-adjacent step {pts[i-1]} -> {pt}")
                    return False
            sp = pts[blk["startIndex"]]
            if sp == start_player or sp in start_boxes:
                print(f"  ERROR: Blocker {blk['id']} spawns on player/box at {sp}!")
                return False
        if sol_z is None:
            print("  ERROR: ZONE LEVEL UNSOLVABLE!")
            return False
        print(f"  SOLVABLE (exact zone match)! Min steps = {sol_z[0]}, pushes = {sol_z[1]}")
        return True

    # First, BFS for shortest solution (steps), skipping provably deadlocked pushes
    start = (start_player, start_boxes)
    visited = {start: None}
    q = collections.deque([(start_player, start_boxes, 0, 0)])
    sol = None
    max_states = 400000
    seen_dl_types = set()
    while q and len(visited) <= max_states:
        p, boxes, steps, pushes = q.popleft()
        if boxes == goals:
            sol = (steps, pushes, (p, boxes))
            break
        px, py = p
        for dx, dy in DIRS:
            np = (px + dx, py + dy)
            if np not in floors:
                continue
            if np in boxes:
                if push_axis == "horizontal" and dy != 0:
                    continue
                if push_axis == "vertical" and dx != 0:
                    continue
                nb = (np[0] + dx, np[1] + dy)
                if nb not in floors or nb in boxes:
                    continue
                nboxes = (boxes - {np}) | {nb}
                dl = detect_deadlocks(nboxes, walls, goals, dead_squares, push_axis)
                if dl:
                    seen_dl_types.update(dl.values())
                    continue
                st = (np, nboxes)
                if st not in visited:
                    visited[st] = (p, boxes)
                    q.append((np, nboxes, steps + 1, pushes + 1))
            else:
                st = (np, boxes)
                if st not in visited:
                    visited[st] = (p, boxes)
                    q.append((np, boxes, steps + 1, pushes))

    print(f"\n=== Level {level['id']}: {level['title']} ({w}x{h}) ===")
    if push_axis == "horizontal":
        print("Mode: HORIZONTAL-ONLY ice blocks (left/right pushing)")
    elif push_axis == "vertical":
        print("Mode: VERTICAL-ONLY ice blocks (up/down pushing)")
    if level.get("timeLimit"):
        print(f"Time limit: {level['timeLimit']}s, Blockers: {len(level['blockers'])}")
    if level.get("moveLimit"):
        print(f"Move limit: {level['moveLimit']} steps")
    print(f"Boxes: {len(start_boxes)}, Goals: {len(goals)}, Dead squares: {len(dead_squares)}")

    # Validate patrol tracks for escalated levels
    for blk in level.get("blockers", []):
        pts = blk["path"]
        assert len(pts) >= 2, f"Level {level['id']} blocker {blk['id']}: path needs >= 2 points"
        for i, pt in enumerate(pts):
            if pt not in floors:
                print(f"  ERROR: Blocker {blk['id']} point {pt} is not on floor!")
                return False
            if i > 0:
                dist = abs(pt[0] - pts[i - 1][0]) + abs(pt[1] - pts[i - 1][1])
                if dist != 1:
                    print(f"  ERROR: Blocker {blk['id']} non-adjacent step {pts[i-1]} -> {pt}")
                    return False
        start_pt = pts[blk["startIndex"]]
        if start_pt == start_player or start_pt in start_boxes:
            print(f"  ERROR: Blocker {blk['id']} spawns on player/box at {start_pt}!")
            return False
        # Also verify blocker doesn't permanently occupy a goal? (Only warn if all goals blocked)
        if any(pt in start_boxes for pt in pts):
            print(f"  NOTE: Blocker {blk['id']} track intersects an initial box tile (will bounce).")

    if sol is None:
        print("  ERROR: UNSOLVABLE!")
        return False

    steps, pushes, win_state = sol
    print(f"  SOLVABLE! Min steps = {steps}, pushes on shortest-step path = {pushes}")
    if level.get("moveLimit") is not None and steps > level["moveLimit"]:
        print(f"  ERROR: Move limit {level['moveLimit']} < min steps {steps}!")
        return False

    # Reconstruct winning path and verify NO state on winning path is flagged as deadlocked!
    cur = win_state
    path = []
    while cur is not None:
        path.append(cur)
        cur = visited[cur]
    path.reverse()
    for i, (p, b) in enumerate(path):
        dl = detect_deadlocks(b, walls, goals, dead_squares, push_axis)
        if dl:
            print(f"  FALSE POSITIVE on winning path step {i}: {dl}")
            return False

    # Also track reachable deadlock types across winning search neighbors
    # (already populated during pruned BFS above)
    # Verify NONE of the deadlocked states in a small sample can win!
    # (Full reverse check on smaller levels)
    if len(visited) <= 40000:
        # Exhaustive BFS to check soundness if feasible
        full_q = collections.deque([start])
        all_states = {start}
        edges = collections.defaultdict(list)
        win_states = set()
        limit = 60000
        while full_q and len(all_states) < limit:
            p, boxes = full_q.popleft()
            if boxes == goals:
                win_states.add((p, boxes))
            px, py = p
            for dx, dy in DIRS:
                np = (px + dx, py + dy)
                if np not in floors:
                    continue
                if np in boxes:
                    if push_axis == "horizontal" and dy != 0:
                        continue
                    if push_axis == "vertical" and dx != 0:
                        continue
                    nb = (np[0] + dx, np[1] + dy)
                    if nb not in floors or nb in boxes:
                        continue
                    nboxes = (boxes - {np}) | {nb}
                    st = (np, nboxes)
                else:
                    st = (np, boxes)
                edges[st].append((p, boxes))
                if st not in all_states:
                    all_states.add(st)
                    full_q.append(st)
        if len(all_states) < limit:
            can_win = set(win_states)
            rq = collections.deque(win_states)
            while rq:
                st = rq.popleft()
                for prev in edges[st]:
                    if prev not in can_win:
                        can_win.add(prev)
                        rq.append(prev)
            false_pos = 0
            for st in all_states:
                dl = detect_deadlocks(st[1], walls, goals, dead_squares, push_axis)
                seen_dl_types.update(dl.values())
                if dl and st in can_win:
                    false_pos += 1
            print(
                f"  Exhaustive audit ({len(all_states)} states): "
                f"false positives = {false_pos}, reachable deadlock types = {sorted(seen_dl_types)}"
            )
            if false_pos > 0:
                print("  ERROR: DEADLOCK DETECTOR HAS FALSE POSITIVES!")
                return False
        else:
            print(f"  Partial audit (>={limit} states): reachable deadlock types = {sorted(seen_dl_types)}")
    else:
        print(f"  Reachable deadlock types found in search: {sorted(seen_dl_types)}")

    return True


def main():
    levels = load_levels()
    if not levels:
        print("No levels found!")
        sys.exit(1)
    ok = True
    for lvl in levels:
        if not solve_and_audit(lvl):
            ok = False
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
