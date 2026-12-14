import heapq
import math
import random
from collections import deque
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT_PNG = Path(__file__).resolve().parent / "stage_map_v5.png"

N = 48  # 48x48 cells (~163m x 163m at 3.4m/cell) - 2.25x area of 32x32!


def load_font(size: int):
    for p in (
        r"C:\Windows\Fonts\YuGothB.ttc",
        r"C:\Windows\Fonts\meiryo.ttc",
        r"C:\Windows\Fonts\msgothic.ttc",
        r"C:\Windows\Fonts\arial.ttf",
    ):
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def generate_liminal_v5(seed: int):
    rng = random.Random(seed)

    # grid[z][x]: None (solid void), 'floor', 'low', 'atrium', 'warehouse', 'corr', 'scale'
    grid = [[None] * N for _ in range(N)]
    room_of = [[-1] * N for _ in range(N)]
    partE = [[False] * N for _ in range(N)]
    partS = [[False] * N for _ in range(N)]
    pillars = set()
    rooms = []  # {id, type, cells, cx, cz, bbox, tag, max_doors, doors, used_sides}
    door_cells = set()
    gimmicks = {}
    corridor_notes = []

    def can_place(x0, z0, w, h, pad=3):
        if x0 < 2 or z0 < 2 or x0 + w > N - 2 or z0 + h > N - 2:
            return False
        for z in range(z0 - pad, z0 + h + pad):
            for x in range(x0 - pad, x0 + w + pad):
                if 0 <= x < N and 0 <= z < N and grid[z][x] is not None:
                    return False
        return True

    def add_room(x0, z0, w, h, rtype, l_ext=None, tag="", max_doors=2):
        rid = len(rooms)
        cells = []
        for z in range(z0, z0 + h):
            for x in range(x0, x0 + w):
                grid[z][x] = rtype
                room_of[z][x] = rid
                cells.append((x, z))
        if l_ext:
            ex, ez, ew, eh = l_ext
            for z in range(ez, ez + eh):
                for x in range(ex, ex + ew):
                    if 2 <= x < N - 2 and 2 <= z < N - 2 and (grid[z][x] is None or room_of[z][x] == rid):
                        grid[z][x] = rtype
                        room_of[z][x] = rid
                        if (x, z) not in cells:
                            cells.append((x, z))
        xs = [c[0] for c in cells]
        zs = [c[1] for c in cells]
        r = {
            "id": rid,
            "type": rtype,
            "cells": cells,
            "cx": sum(xs) / len(xs),
            "cz": sum(zs) / len(zs),
            "bbox": (min(xs), min(zs), max(xs), max(zs)),
            "tag": tag,
            "max_doors": max_doors,
            "doors": 0,
            "used_sides": set(),  # 'N','S','E','W' - max 1 doorway per side!
        }
        rooms.append(r)
        return r

    def register_door(rid, side, cell):
        rooms[rid]["doors"] += 1
        rooms[rid]["used_sides"].add(side)
        door_cells.add(cell)

    # ----------------------------------------------------------
    # 1. Start Warehouse -> Entry Room (4x5)
    # ----------------------------------------------------------
    entry_w, entry_h = 4, 5
    entry_x = rng.randint(27, 33)
    entry_z = N - 10
    # Entry room has ONLY 2 doors total: South (steel door from warehouse) + North-East (stub)
    entry = add_room(entry_x, entry_z, entry_w, entry_h, "floor", tag="entry", max_doors=2)

    wh_x = entry_x + 1
    wh_z = N - 4
    wh = add_room(wh_x, wh_z, 2, 2, "warehouse", tag="warehouse", max_doors=1)
    steel_cell = (wh_x, wh_z - 1)
    grid[steel_cell[1]][steel_cell[0]] = "corr"
    register_door(wh["id"], "N", steel_cell)
    register_door(entry["id"], "S", steel_cell)

    # ----------------------------------------------------------
    # 2. Signature Crank Long Corridor Spine:
    #    4x5 Entry -> back-right 2 cells north -> turn left 18-22 cells!
    #    With 2-3 dead-end / 1-door mid-corridor rooms branching off cleanly!
    # ----------------------------------------------------------
    stub_x = entry_x + entry_w - 1
    stub_len = 2
    turn_z = entry_z - stub_len
    for k in range(1, stub_len + 1):
        grid[entry_z - k][stub_x] = "corr"
    register_door(entry["id"], "N", (stub_x, entry_z - 1))

    long_len = rng.randint(18, 22)
    long_end_x = max(4, stub_x - long_len)
    actual_long_len = stub_x - long_end_x
    for x in range(long_end_x, stub_x + 1):
        grid[turn_z][x] = "corr"

    corridor_notes.append(((stub_x + long_end_x) // 2, turn_z, f"← {actual_long_len}マス ロング廊下"))

    # Attach 2-3 strictly 1-door (dead-end!) mid-corridor rooms along the long corridor
    mid_offsets = [5, 11, actual_long_len - 3]
    attached_mid = []
    for idx, off in enumerate(mid_offsets):
        mx = stub_x - off
        if mx < 5 or mx > N - 6:
            continue
        go_south = (idx % 2 == 0)
        rw = rng.choice([3, 4])
        rh = rng.choice([3, 4])
        rx = max(3, min(N - 3 - rw, mx - rw // 2))
        rz = (turn_z + 2) if go_south else (turn_z - 1 - rh)
        rtype = "low" if idx == 0 else "floor"
        if can_place(rx, rz, rw, rh, pad=1):
            if go_south and rx + rw > entry_x - 3:
                continue
            # STRICTLY max_doors=1 so NO extra corridors can ever attach to these mid-rooms!
            r = add_room(rx, rz, rw, rh, rtype, tag=f"mid_{idx}", max_doors=1)
            door_z = (turn_z + 1) if go_south else (turn_z - 1)
            door_x = max(rx, min(rx + rw - 1, mx))
            grid[door_z][door_x] = "corr"
            register_door(r["id"], "N" if go_south else "S", (door_x, door_z))
            attached_mid.append(r)

    # Second long crank arm going north from the far-left end of the long corridor (14-18 cells!)
    north_len = rng.randint(14, 18)
    north_end_z = max(5, turn_z - north_len)
    for z in range(north_end_z, turn_z):
        if grid[z][long_end_x] is None:
            grid[z][long_end_x] = "corr"
    # Right turn at top of north arm (8-12 cells)
    hook_len = rng.randint(8, 12)
    for x in range(long_end_x, min(N - 4, long_end_x + hook_len + 1)):
        if grid[north_end_z][x] is None:
            grid[north_end_z][x] = "corr"

    # ----------------------------------------------------------
    # 3. Signature Landmarks (generous pad=3 spacing!)
    # ----------------------------------------------------------
    # White Fog Atrium (7x6 or 6x7) in upper-center
    atr = None
    for _ in range(100):
        aw, ah = rng.choice([(7, 6), (6, 7), (7, 7)])
        ax = rng.randint(14, 24)
        az = rng.randint(4, 12)
        if can_place(ax, az, aw, ah, pad=3):
            atr = add_room(ax, az, aw, ah, "atrium", tag="atrium", max_doors=2)
            break

    # Elevator Hall (far upper-right, L-shaped, max 2 doors)
    elv = None
    for _ in range(100):
        ex = rng.randint(34, 39)
        ez = rng.randint(3, 10)
        if can_place(ex, ez, 5, 4, pad=3):
            l_ext = (ex + 2, ez + 3, 3, 3) if can_place(ex + 2, ez + 4, 3, 2, pad=2) else None
            elv = add_room(ex, ez, 5, 4, "floor", l_ext=l_ext, tag="elv", max_doors=2)
            break

    # Scale-Collapse Corridor (long 10-12 cell special corridor, strictly 2 doors: West & East ends)
    scale_room = None
    for _ in range(80):
        sw = rng.randint(9, 12)
        sx = rng.randint(16, N - 4 - sw)
        sz = rng.randint(16, 22)
        if can_place(sx, sz, sw, 2, pad=3):
            scale_room = add_room(sx, sz, sw, 2, "scale", tag="scale", max_doors=2)
            break

    # Mega Pillar Hall (big 8x6 open hall with pillars, max 3 doors)
    pillar_hall = None
    for _ in range(80):
        px = rng.randint(30, 37)
        pz = rng.randint(22, 30)
        if can_place(px, pz, 8, 6, pad=3):
            pillar_hall = add_room(px, pz, 8, 6, "floor", tag="pillar_hall", max_doors=3)
            break

    # ----------------------------------------------------------
    # 4. Asymmetric Rooms & Dead-End Low-Ceiling Rooms across 48x48 (pad=3!)
    # ----------------------------------------------------------
    low_extra = []
    for _ in range(120):
        if len(low_extra) >= 3:
            break
        rw, rh = rng.choice([(3, 4), (4, 3), (4, 4), (3, 3)])
        rx = rng.randint(3, N - 3 - rw)
        rz = rng.randint(3, N - 4 - rh)
        if can_place(rx, rz, rw, rh, pad=3):
            # Dead-end low rooms: strictly 1 doorway!
            low_extra.append(add_room(rx, rz, rw, rh, "low", tag="low", max_doors=1))

    size_pool = [(7, 5), (6, 5), (6, 4), (5, 5), (5, 4), (4, 5), (4, 4), (6, 3), (3, 6)]
    for _ in range(420):
        walkable = sum(1 for z in range(N) for x in range(N) if grid[z][x] is not None)
        if walkable / (N * N) > 0.34:
            break
        rw, rh = rng.choice(size_pool)
        rx = rng.randint(3, N - 3 - rw)
        rz = rng.randint(3, N - 4 - rh)
        if can_place(rx, rz, rw, rh, pad=3):
            l_ext = None
            if rng.random() < 0.40:
                ew, eh = rng.choice([(3, 3), (4, 2), (2, 4)])
                ex = rx + rw - 1 if rng.random() < 0.5 else rx - ew + 1
                ez = rz + rh - 1 if rng.random() < 0.5 else rz - eh + 1
                if can_place(ex, ez, ew, eh, pad=3):
                    l_ext = (ex, ez, ew, eh)
            # Half of normal rooms are 1-door dead-ends or 2-door pass-throughs -> super clean!
            md = 2 if (rw * rh >= 20 or l_ext) else rng.choice([1, 2])
            add_room(rx, rz, rw, rh, "floor", l_ext=l_ext, max_doors=md)

    # ----------------------------------------------------------
    # 5. Strict Slim A* Corridor Router:
    #    - Respects each room's `max_doors` AND `used_sides` (max 1 door per side!)
    #    - Strongly prefers joining EXISTING corridors cleanly (T-junctions) instead of
    #      punching extra doors into already-connected rooms!
    #    - Heavy anti-parallel penalty within 2 cells so corridors stay crisp & isolated!
    # ----------------------------------------------------------
    wh_cells = set(wh["cells"])

    def get_components():
        comp_id = [[-1] * N for _ in range(N)]
        comps = []
        for z in range(N):
            for x in range(N):
                if grid[z][x] is None or (x, z) in wh_cells or comp_id[z][x] != -1:
                    continue
                cid = len(comps)
                q = deque([(x, z)])
                comp_id[z][x] = cid
                cells = []
                while q:
                    cx, cz = q.popleft()
                    cells.append((cx, cz))
                    for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nx, nz = cx + dx, cz + dz
                        if 0 <= nx < N and 0 <= nz < N and grid[nz][nx] is not None and (nx, nz) not in wh_cells and comp_id[nz][nx] == -1:
                            comp_id[nz][nx] = cid
                            q.append((nx, nz))
                comps.append(cells)
        return comps

    def room_exit_candidates(r, allow_full=False):
        if not allow_full and r["doors"] >= r["max_doors"]:
            return []
        side_map = {(0, -1): "N", (0, 1): "S", (1, 0): "E", (-1, 0): "W"}
        cands = []
        for x, z in r["cells"]:
            for (dx, dz), sname in side_map.items():
                if not allow_full and sname in r["used_sides"]:
                    continue
                nx, nz = x + dx, z + dz
                if 2 <= nx < N - 2 and 2 <= nz < N - 2 and grid[nz][nx] is None and (nx, nz) not in wh_cells:
                    # Keep doors well spaced from any existing doorway
                    if any(abs(nx - dcx) + abs(nz - dcz) <= 4 for dcx, dcz in door_cells):
                        continue
                    # Ensure flanks at the doorway are solid (clean 1-cell neck!)
                    if grid[nz + dx][nx - dz] is None and grid[nz - dx][nx + dz] is None:
                        cands.append((nx, nz, dx, dz, r["id"], sname))
        return cands

    def route_room_to_network(src_room, target_cells):
        """Connect `src_room` cleanly into the existing main network (preferring corridor T-junctions!)."""
        starts = room_exit_candidates(src_room, allow_full=True)
        if not starts:
            return False

        # Goal cells: existing corridor cells in target_cells (preferred!) + available room exits in target_cells
        target_set = set(target_cells)
        goal_map = {}  # (gx, gz) -> (rid_or_None, side_or_None, base_penalty)

        # 1) Corridor cells in main network (best targets - creates clean T-junctions without overloading rooms!)
        for x, z in target_cells:
            if grid[z][x] == "corr":
                # Don't T-junction right next to an existing doorway
                if any(abs(x - dcx) + abs(z - dcz) <= 2 for dcx, dcz in door_cells):
                    continue
                goal_map[(x, z)] = (None, None, 0.0)

        # 2) Rooms in main network that still have spare doorway capacity
        target_rids = {room_of[z][x] for x, z in target_cells if room_of[z][x] >= 0}
        for trid in target_rids:
            tr = rooms[trid]
            if tr["doors"] < tr["max_doors"]:
                for gx, gz, _, _, rid, sname in room_exit_candidates(tr, allow_full=False):
                    if (gx, gz) not in goal_map:
                        goal_map[(gx, gz)] = (rid, sname, 4.0)  # Slight preference for T-junctions over room doors

        if not goal_map:
            return False

        # Pick heuristic target = closest goal cell to src_room center
        gx0, gz0 = min(goal_map.keys(), key=lambda p: abs(p[0] - src_room["cx"]) + abs(p[1] - src_room["cz"]))

        pq = []
        best_cost = {}
        parent = {}
        start_meta = {}
        for sx, sz, dx, dz, srid, sside in starts:
            st = (sx, sz, dx, dz)
            h = abs(sx - gx0) + abs(sz - gz0)
            heapq.heappush(pq, (h, 0.0, sx, sz, dx, dz))
            best_cost[st] = 0.0
            parent[st] = None
            start_meta[st] = (srid, sside)

        found = None
        while pq:
            _, cost, x, z, pdx, pdz = heapq.heappop(pq)
            if (x, z) in goal_map:
                found = (x, z, pdx, pdz)
                break
            if cost > best_cost.get((x, z, pdx, pdz), 1e9):
                continue

            for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                nx, nz = x + dx, z + dz
                if not (2 <= nx < N - 2 and 2 <= nz < N - 2):
                    continue
                if (nx, nz) in wh_cells:
                    continue
                is_goal = (nx, nz) in goal_map
                if grid[nz][nx] is not None and not is_goal:
                    continue

                step_cost = 1.0
                if (pdx, pdz) != (0, 0) and (dx, dz) != (pdx, pdz):
                    step_cost += 2.2  # Favor long clean straight runs!

                if not is_goal:
                    # STRICT anti-parallel / anti-clumping checks!
                    for sx, sz in ((-dz, dx), (dz, -dx)):
                        fx, fz = nx + sx, nz + sz
                        if 0 <= fx < N and 0 <= fz < N and grid[fz][fx] is not None:
                            step_cost += 60.0  # Practically forbidden to run adjacent!
                    for sx, sz in ((-dz * 2, dx * 2), (dz * 2, -dx * 2)):
                        fx, fz = nx + sx, nz + sz
                        if 0 <= fx < N and 0 <= fz < N and grid[fz][fx] is not None:
                            step_cost += 7.0   # Strongly avoid 1-cell parallel strips!
                    for sx in (-1, 1):
                        for sz in (-1, 1):
                            fx, fz = nx + sx, nz + sz
                            if 0 <= fx < N and 0 <= fz < N and grid[fz][fx] is not None:
                                step_cost += 2.0
                else:
                    step_cost += goal_map[(nx, nz)][2]

                nc = cost + step_cost
                nst = (nx, nz, dx, dz)
                if nc < best_cost.get(nst, 1e9):
                    best_cost[nst] = nc
                    parent[nst] = (x, z, pdx, pdz)
                    h = abs(nx - gx0) + abs(nz - gz0)
                    heapq.heappush(pq, (nc + h, nc, nx, nz, dx, dz))

        if found is None:
            return False

        # Reconstruct path
        cur = found
        path = []
        first_state = None
        while cur is not None:
            path.append((cur[0], cur[1]))
            if parent[cur] is None:
                first_state = cur
            cur = parent[cur]
        path.reverse()

        for px, pz in path:
            if grid[pz][px] is None:
                grid[pz][px] = "corr"

        # Register doors on src_room and (if applicable) dst_room
        srid, sside = start_meta[first_state]
        register_door(srid, sside, path[0])
        trid, tside, _ = goal_map[(found[0], found[1])]
        if trid is not None:
            register_door(trid, tside, path[-1])
        else:
            door_cells.add(path[-1])
        return True

    # Connect every disconnected room into the main network (closest first -> natural branching tree!)
    for _ in range(60):
        comps = get_components()
        if len(comps) <= 1:
            break
        main_idx = 0
        for idx, c in enumerate(comps):
            if entry["cells"][0] in c:
                main_idx = idx
                break
        main_cells = comps[main_idx]

        # Find closest disconnected room
        best_room = None
        best_d = 1e9
        for idx, c in enumerate(comps):
            if idx == main_idx:
                continue
            rids = {room_of[z][x] for x, z in c if room_of[z][x] >= 0}
            for rid in rids:
                r = rooms[rid]
                d = min(abs(r["cx"] - mx) + abs(r["cz"] - mz) for mx, mz in main_cells[::4])
                if d < best_d:
                    best_d = d
                    best_room = r
        if best_room is None:
            break
        if not route_room_to_network(best_room, main_cells):
            break

    # Add ONLY 2 wide-area circulation loops (only from rooms with spare doorway capacity!)
    loop_cands = [r for r in rooms if r["doors"] < r["max_doors"] and r["tag"] not in ("warehouse", "entry")]
    rng.shuffle(loop_cands)
    loops = 0
    for r in loop_cands:
        if loops >= 2:
            break
        # Pick far corridor cells (>= 14 cells away) to create a true macro loop, NEVER a tiny mini-loop!
        far_corrs = [
            (x, z) for z in range(N) for x in range(N)
            if grid[z][x] == "corr" and math.hypot(x - r["cx"], z - r["cz"]) >= 14.0
        ]
        if far_corrs and route_room_to_network(r, far_corrs):
            loops += 1

    # ----------------------------------------------------------
    # 6. Interior Partial Partitions & Irregular Thick Pillars
    # ----------------------------------------------------------
    for r in rooms:
        x0, z0, x1, z1 = r["bbox"]
        rw, rh = x1 - x0 + 1, z1 - z0 + 1
        if r["type"] == "atrium":
            cands = [(x, z) for x, z in r["cells"] if x0 < x < x1 and z0 < z < z1]
            rng.shuffle(cands)
            for px, pz in cands:
                if len([p for p in pillars if p in r["cells"]]) >= 3:
                    break
                if all(abs(px - qx) + abs(pz - qz) >= 2 for qx, qz in pillars):
                    pillars.add((px, pz))
        elif r["tag"] == "pillar_hall":
            for zz in range(z0 + 1, z1, 2):
                for xx in range(x0 + 1, x1, 2):
                    if rng.random() < 0.7:
                        pillars.add((xx, zz))
        elif r["type"] == "floor" and len(r["cells"]) >= 16:
            cands = [(x, z) for x, z in r["cells"] if x0 < x < x1 and z0 < z < z1]
            rng.shuffle(cands)
            want_p = rng.choice([1, 2]) if len(r["cells"]) >= 24 else rng.choice([0, 1])
            for px, pz in cands:
                if len([p for p in pillars if p in r["cells"]]) >= want_p:
                    break
                if all(abs(px - qx) + abs(pz - qz) >= 2 for qx, qz in pillars):
                    pillars.add((px, pz))

            if rw >= 4 and rh >= 4 and rng.random() < 0.72:
                if rng.random() < 0.5:
                    pz = rng.randint(z0 + 1, z1 - 1)
                    px_start = x0 if rng.random() < 0.5 else x0 + 1
                    for k in range(min(3, rw - 2)):
                        px = px_start + k
                        if (px, pz) in r["cells"] and (px, pz + 1) in r["cells"]:
                            partS[pz][px] = True
                else:
                    px = rng.randint(x0 + 1, x1 - 1)
                    pz_start = z0 if rng.random() < 0.5 else z0 + 1
                    for k in range(min(3, rh - 2)):
                        pz = pz_start + k
                        if (px, pz) in r["cells"] and (px + 1, pz) in r["cells"]:
                            partE[pz][px] = True

    # ----------------------------------------------------------
    # 7. Guiding Floor Tape
    # ----------------------------------------------------------
    tape = []
    cx, cz = entry_x + 1, entry_z + 2
    tape.append((cx, cz))
    while cx < stub_x:
        cx += 1
        tape.append((cx, cz))
    while cz > turn_z:
        cz -= 1
        tape.append((cx, cz))
    for _ in range(min(13, actual_long_len - 3)):
        cx -= 1
        tape.append((cx, cz))

    # ----------------------------------------------------------
    # 8. Gimmick Labels
    # ----------------------------------------------------------
    gimmicks[(wh_x, wh_z + 1)] = ("地下倉庫(開始)", (90, 160, 230))
    gimmicks[steel_cell] = ("鉄扉", (235, 95, 75))
    gimmicks[(entry_x + 1, entry_z + 2)] = ("開始部屋(4×5)", (235, 110, 175))
    if atr:
        gimmicks[(int(atr["cx"]), int(atr["cz"]))] = ("吹き抜け(白フォグ)", (40, 50, 60))
    if elv:
        gimmicks[(int(elv["cx"]), int(elv["cz"]))] = ("ELV ▲1F", (80, 220, 150))
    if scale_room:
        gimmicks[(int(scale_room["cx"]), int(scale_room["cz"]))] = ("スケール崩壊廊下", (180, 120, 220))
    if pillar_hall:
        gimmicks[(int(pillar_hall["cx"]), int(pillar_hall["cz"]))] = ("柱の大広間", (245, 225, 145))
    if attached_mid:
        r0 = attached_mid[0]
        gimmicks[(int(r0["cx"]), int(r0["cz"]))] = ("途中部屋(低天井)", (245, 170, 60))
    if len(attached_mid) >= 2:
        r1 = attached_mid[1]
        gimmicks[(int(r1["cx"]), int(r1["cz"]))] = ("途中部屋", (245, 220, 140))
    if low_extra:
        lr = low_extra[0]
        gimmicks[(int(lr["cx"]), int(lr["cz"]))] = ("白いベッド", (245, 245, 245))

    return grid, partE, partS, pillars, tape, gimmicks, corridor_notes


# ============================================================
# Render 2 crisp 48x48 maps side-by-side
# ============================================================
CELL = 15
MAP_PX = N * CELL  # 720px
PAD = 32
GAP = 36
HEADER = 78
FOOTER = 82

W = PAD * 2 + MAP_PX * 2 + GAP
H = HEADER + MAP_PX + FOOTER

img = Image.new("RGB", (W, H), (22, 24, 28))
draw = ImageDraw.Draw(img)

f_title = load_font(19)
f_sub = load_font(13)
f_lbl = load_font(11)
f_leg = load_font(12)

FLOOR_COLS = {
    None: (34, 37, 43),
    "floor": (214, 194, 134),
    "corr": (204, 184, 124),
    "low": (166, 148, 98),
    "atrium": (240, 244, 248),
    "warehouse": (92, 104, 122),
    "scale": (176, 142, 196),
}


def draw_map(ox, oy, seed, title_txt):
    grid, partE, partS, pillars, tape, gimmicks, notes = generate_liminal_v5(seed)

    draw.text((ox, 16), title_txt, fill=(242, 238, 224), font=f_title)
    draw.text((ox, 45), "48×48（約163m四方）＋ 部屋の出入口上限(1〜2口)厳守 ＋ 並走禁止の細廊下", fill=(165, 172, 182), font=f_sub)
    draw.rectangle([ox, oy, ox + MAP_PX, oy + MAP_PX], fill=(34, 37, 43), outline=(60, 65, 74), width=1)

    for z in range(N):
        for x in range(N):
            t = grid[z][x]
            if t is None:
                continue
            x0, y0 = ox + x * CELL, oy + z * CELL
            c = FLOOR_COLS[t]
            draw.rectangle([x0, y0, x0 + CELL - 1, y0 + CELL - 1], fill=c)
            gc = tuple(max(0, v - 12) for v in c)
            draw.rectangle([x0, y0, x0 + CELL - 1, y0 + CELL - 1], outline=gc, width=1)

    for z in range(N):
        for x in range(N):
            a = grid[z][x]
            x0, y0 = ox + x * CELL, oy + z * CELL
            if x + 1 < N and (a is None) != (grid[z][x + 1] is None):
                draw.line([(x0 + CELL, y0), (x0 + CELL, y0 + CELL)], fill=(18, 20, 24), width=2)
            if z + 1 < N and (a is None) != (grid[z + 1][x] is None):
                draw.line([(x0, y0 + CELL), (x0 + CELL, y0 + CELL)], fill=(18, 20, 24), width=2)
            if partE[z][x]:
                draw.line([(x0 + CELL, y0 + 1), (x0 + CELL, y0 + CELL - 1)], fill=(42, 36, 26), width=2)
            if partS[z][x]:
                draw.line([(x0 + 1, y0 + CELL), (x0 + CELL - 1, y0 + CELL)], fill=(42, 36, 26), width=2)

    for i in range(len(tape) - 1):
        x1, z1 = tape[i]
        x2, z2 = tape[i + 1]
        p1 = (ox + x1 * CELL + CELL // 2, oy + z1 * CELL + CELL // 2)
        p2 = (ox + x2 * CELL + CELL // 2, oy + z2 * CELL + CELL // 2)
        mx = int((p1[0] + p2[0]) * 0.5)
        my = int((p1[1] + p2[1]) * 0.5)
        draw.ellipse([mx - 2, my - 2, mx + 2, my + 2], fill=(225, 125, 30))

    for px, pz in pillars:
        x0, y0 = ox + px * CELL + 2, oy + pz * CELL + 2
        x1, y1 = ox + (px + 1) * CELL - 3, oy + (pz + 1) * CELL - 3
        draw.rectangle([x0, y0, x1, y1], fill=(78, 74, 66), outline=(22, 22, 24), width=2)

    for nx, nz, txt in notes:
        cx, cy = ox + nx * CELL, oy + nz * CELL - 18
        tw = len(txt) * 10 + 10
        draw.rectangle([cx - tw // 2, cy, cx + tw // 2, cy + 16], fill=(48, 36, 18), outline=(235, 175, 75), width=1)
        draw.text((cx - tw // 2 + 5, cy + 2), txt, fill=(255, 225, 130), font=f_lbl)

    for (gx, gz), (label, col) in gimmicks.items():
        cx, cy = ox + gx * CELL + CELL // 2, oy + gz * CELL + CELL // 2
        draw.rectangle([cx - 3, cy - 3, cx + 3, cy + 3], fill=col, outline=(18, 20, 24), width=1)
        tw = len(label) * 10 + 8
        th = 16
        lx = max(ox + 4, min(ox + MAP_PX - tw - 4, cx - tw // 2))
        ly = max(oy + 4, min(oy + MAP_PX - th - 4, cy + 5))
        draw.rectangle([lx, ly, lx + tw, ly + th], fill=(24, 28, 36), outline=(95, 104, 118), width=1)
        draw.text((lx + 4, ly + 2), label, fill=(245, 245, 245), font=f_lbl)


draw_map(PAD, HEADER, 505, "提案 v5（Seed #505）：48×48（約163m四方）連結絞り込み")
draw_map(PAD + MAP_PX + GAP, HEADER, 909, "提案 v5（Seed #909）：別シード自動生成（48×48）")

leg_y = HEADER + MAP_PX + 18
legend_items = [
    ((214, 194, 134), "通常フロア (3.2m)"),
    ((166, 148, 98), "低天井の小部屋 (2.5m)"),
    ((240, 244, 248), "吹き抜け (白フォグ)"),
    ((176, 142, 196), "スケール崩壊廊下"),
    ((92, 104, 122), "地下倉庫 (開始)"),
    ((78, 74, 66), "太い角柱 (不規則)"),
    ((42, 36, 26), "途中切れ仕切り壁"),
    ((225, 125, 30), "床の案内テープ"),
]
cx = PAD
cy = leg_y
for idx, (col, lbl) in enumerate(legend_items):
    draw.rectangle([cx, cy + 2, cx + 16, cy + 16], fill=col, outline=(180, 185, 195))
    draw.text((cx + 22, cy), lbl, fill=(225, 230, 235), font=f_leg)
    cx += 360
    if (idx + 1) % 4 == 0:
        cx = PAD
        cy += 28

img.save(OUT_PNG)
print("Saved:", OUT_PNG, img.size)
