#!/usr/bin/env python3
"""
Minimal Minecraft 26.3 test client (protocol 777) for local tests of the lobby network.
Only meant for an OFFLINE test proxy on 127.0.0.1 (no Mojang login, no encryption).

Supports: login, configuration phase (including server switches via Velocity), keep-alive, teleport confirmation,
chat/system messages, titles, boss bars, entities (add/remove), commands, movement, clicking/hitting entities.
Packet ids come from the vanilla report (java -DbundlerMainClass=net.minecraft.data.Main -jar paper.jar --reports).
"""
import queue
import socket
import struct
import threading
import time
import uuid
import zlib

PROTOCOL = 777
MANNEQUIN, TEXT_DISPLAY = 84, 135

# --- Packet ids (26.3) ----------------------------------------------------------------------------
C_LOGIN = dict(disconnect=0x00, hello=0x01, finished=0x02, compression=0x03, custom_query=0x04, cookie_request=0x05)
S_LOGIN = dict(hello=0x00, custom_query_answer=0x02, ack=0x03)
C_CFG = dict(cookie_request=0x00, custom_payload=0x01, disconnect=0x02, finish=0x03, keep_alive=0x04, ping=0x05,
             known_packs=0x0F)
S_CFG = dict(client_information=0x00, custom_payload=0x02, finish=0x03, keep_alive=0x04, pong=0x05, known_packs=0x07)
C_PLAY = dict(add_entity=0x01, block_update=0x08, section_blocks_update=0x56, boss_event=0x09, chunk_batch_finished=0x0B, disconnect=0x20, keep_alive=0x2D,
              login=0x32, ping=0x3E, player_position=0x49, remove_entities=0x4E, set_action_bar=0x59,
              set_subtitle=0x72, set_title=0x74, start_configuration=0x78, system_chat=0x7C, player_chat=0x42, tab_list=0x7D,
              disguised_chat=0x21)
S_PLAY = dict(accept_teleport=0x00, attack=0x01, player_action=0x29, use_item_on=0x42, chat_command=0x07, chunk_batch_received=0x0B,
              configuration_ack=0x10, client_tick_end=0x0D, custom_payload=0x16, interact=0x1A, keep_alive=0x1C, move_pos=0x1E, player_loaded=0x2C, pong=0x2D)


# --- Encoding -------------------------------------------------------------------------------------
def varint(n):
    n &= 0xFFFFFFFF
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def string(s):
    b = s.encode("utf-8")
    return varint(len(b)) + b


class Reader:
    def __init__(self, data, pos=0):
        self.d, self.p = data, pos

    def varint(self):
        n = shift = 0
        while True:
            b = self.d[self.p]
            self.p += 1
            n |= (b & 0x7F) << shift
            if not b & 0x80:
                break
            shift += 7
        if n & 0x80000000:
            n -= 1 << 32
        return n

    def varlong(self):
        n = shift = 0
        while True:
            b = self.d[self.p]
            self.p += 1
            n |= (b & 0x7F) << shift
            if not b & 0x80:
                break
            shift += 7
        return n

    def take(self, k):
        v = self.d[self.p:self.p + k]
        self.p += k
        return v

    def string(self):
        return self.take(self.varint()).decode("utf-8", "replace")

    def u8(self):
        return self.take(1)[0]

    def i32(self):
        return struct.unpack(">i", self.take(4))[0]

    def i64(self):
        return struct.unpack(">q", self.take(8))[0]

    def f32(self):
        return struct.unpack(">f", self.take(4))[0]

    def f64(self):
        return struct.unpack(">d", self.take(8))[0]

    def uuid(self):
        return uuid.UUID(bytes=self.take(16))

    def nbt(self):
        """Network NBT (unnamed root tag)."""
        t = self.u8()
        return None if t == 0 else self._payload(t)

    def _payload(self, t):
        if t == 1: return struct.unpack(">b", self.take(1))[0]
        if t == 2: return struct.unpack(">h", self.take(2))[0]
        if t == 3: return self.i32()
        if t == 4: return self.i64()
        if t == 5: return self.f32()
        if t == 6: return self.f64()
        if t == 7: return self.take(self.i32())
        if t == 8:
            n = struct.unpack(">H", self.take(2))[0]
            return self.take(n).decode("utf-8", "replace")
        if t == 9:
            et = self.u8()
            n = self.i32()
            return [self._payload(et) for _ in range(n)]
        if t == 10:
            out = {}
            while True:
                tt = self.u8()
                if tt == 0:
                    return out
                n = struct.unpack(">H", self.take(2))[0]
                key = self.take(n).decode("utf-8", "replace")
                out[key] = self._payload(tt)
        if t == 11: return [self.i32() for _ in range(self.i32())]
        if t == 12: return [self.i64() for _ in range(self.i32())]
        raise ValueError("NBT type %d" % t)


def flatten(c):
    """Plain text from an (NBT) text component."""
    if c is None: return ""
    if isinstance(c, str): return c
    if isinstance(c, list): return "".join(flatten(x) for x in c)
    if isinstance(c, dict):
        s = ""
        if "text" in c: s += str(c["text"])
        if "translate" in c:
            s += "{%s}" % c["translate"]
            if "with" in c: s += "(" + ", ".join(flatten(x) for x in c["with"]) + ")"
        if "extra" in c: s += flatten(c["extra"])
        if "" in c: s += flatten(c[""])
        return s
    return str(c)


class Client:
    def __init__(self, name, host="127.0.0.1", port=25599, verbose=False):
        self.name, self.host, self.port, self.verbose = name, host, port, verbose
        self.sock = socket.create_connection((host, port), timeout=10)
        self.sock.settimeout(None)
        self.threshold = -1
        self.state = "login"
        self.lock = threading.Lock()
        self.events = queue.Queue()
        self.log = []            # all events (time, kind, data)
        self.entities = {}       # id -> (type, x, y, z)
        self.chat = []           # plain text of all chat/system messages
        self.bossbars = {}       # uuid -> title
        self.tablist = None      # (header, footer) plain text of the last tab list header/footer
        self.pos = None
        self.blocks = {}         # (x, y, z) -> block state id (from block_update)
        self.server_switches = 0
        self.closed = None
        self.uuid = None
        self._send_raw(0x00, varint(PROTOCOL) + string(host) + struct.pack(">H", port) + varint(2))
        self._send_raw(S_LOGIN["hello"], string(name) + uuid.uuid3(uuid.NAMESPACE_DNS, name).bytes)
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    # ---- Sending
    def _send_raw(self, pid, payload):
        data = varint(pid) + payload
        if self.threshold >= 0:
            if len(data) >= self.threshold:
                inner = varint(len(data)) + zlib.compress(data)
            else:
                inner = varint(0) + data
        else:
            inner = data
        with self.lock:
            self.sock.sendall(varint(len(inner)) + inner)

    def command(self, cmd):
        time.sleep(0.3)  # Velocity: command-rate-limit 50 ms, otherwise the command goes to the backend server
        self._event("send", "/" + cmd)
        self._send_raw(S_PLAY["chat_command"], string(cmd))

    def move(self, x, y, z):
        self._send_raw(S_PLAY["move_pos"], struct.pack(">dddB", x, y, z, 1))
        # 26.3: at most one position packet per client tick, the tick end must be reported
        self._send_raw(S_PLAY["client_tick_end"], b"")
        self.pos = (x, y, z)

    def walk_to(self, x, y, z, step=0.8):
        """Straight line, one position per tick. Stops when the server teleports the player meanwhile."""
        sx, sy, sz = self.pos
        dist = ((x - sx) ** 2 + (z - sz) ** 2) ** 0.5
        n = max(1, int(dist / step) + 1)
        self.teleported = False
        for i in range(1, n + 1):
            if self.teleported:
                return False
            self.move(sx + (x - sx) * i / n, sy + (y - sy) * i / n, sz + (z - sz) * i / n)
            time.sleep(0.06)
        return True

    def jump_to(self, x, y, z, apex=1.3, step=0.5):
        """Jump arc onto a block top (x, y, z = feet position): up, over, down - no path through blocks."""
        sx, sy, sz = self.pos
        top = max(sy, y) + apex
        for target in ((sx, top, sz), (x, top, z), (x, y, z)):
            if not self._line(target, step):
                return False
        return True

    def _line(self, target, step):
        sx, sy, sz = self.pos
        x, y, z = target
        dist = ((x - sx) ** 2 + (y - sy) ** 2 + (z - sz) ** 2) ** 0.5
        n = max(1, int(dist / step) + 1)
        self.teleported = False
        for i in range(1, n + 1):
            if self.teleported:
                return False
            self.move(sx + (x - sx) * i / n, sy + (y - sy) * i / n, sz + (z - sz) * i / n)
            time.sleep(0.06)
        return True

    def interact(self, eid):
        # entityId, hand (0 = main hand), location relative to the entity (LpVec3: 0x00 = zero vector), sneaking
        self._event("send", "interact %d" % eid)
        self._send_raw(S_PLAY["interact"], varint(eid) + varint(0) + b"\x00" + b"\x00")

    def attack(self, eid):
        self._event("send", "attack %d" % eid)
        self._send_raw(S_PLAY["attack"], varint(eid))

    @staticmethod
    def _pos(x, y, z):
        return struct.pack(">q", ((x & 0x3FFFFFF) << 38) | ((z & 0x3FFFFFF) << 12) | (y & 0xFFF))

    def left_click_block(self, x, y, z, face=1):
        """START_DESTROY_BLOCK on a block (what the client sends when you left-click it)."""
        self._seq = getattr(self, "_seq", 0) + 1
        self._event("send", "left-click %d %d %d" % (x, y, z))
        self._send_raw(S_PLAY["player_action"], varint(0) + self._pos(x, y, z) + bytes([face]) + varint(self._seq))

    def right_click_block(self, x, y, z, face=1):
        """use_item_on with the main hand (right-click on a block)."""
        self._seq = getattr(self, "_seq", 0) + 1
        self._event("send", "right-click %d %d %d" % (x, y, z))
        self._send_raw(S_PLAY["use_item_on"], varint(0) + self._pos(x, y, z) + varint(face)
                       + struct.pack(">fff", 0.5, 1.0, 0.5) + b"\x00\x00" + varint(self._seq))

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()

    # ---- Events
    def _event(self, kind, data):
        t = time.time()
        self.log.append((t, kind, data))
        self.events.put((t, kind, data))
        if self.verbose:
            print("  [%s] %s %s: %s" % (time.strftime("%H:%M:%S"), self.name, kind, data), flush=True)

    def wait(self, pred, timeout=15.0):
        """Waits for an event (kind, data) for which pred(kind, data) is true."""
        end = time.time() + timeout
        while True:
            left = end - time.time()
            if left <= 0:
                return None
            try:
                _, kind, data = self.events.get(timeout=left)
            except queue.Empty:
                return None
            if pred(kind, data):
                return (kind, data)

    def drain(self):
        while not self.events.empty():
            self.events.get_nowait()

    def npc_ids(self):
        return [eid for eid, e in self.entities.items() if e[0] == MANNEQUIN]

    # ---- Receiving
    def _read_exact(self, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("connection closed")
            buf += chunk
        return bytes(buf)

    def _read_packet(self):
        n = shift = 0
        while True:
            b = self._read_exact(1)[0]
            n |= (b & 0x7F) << shift
            if not b & 0x80:
                break
            shift += 7
        data = self._read_exact(n)
        if self.threshold >= 0:
            r = Reader(data)
            dlen = r.varint()
            data = zlib.decompress(data[r.p:]) if dlen else data[r.p:]
        r = Reader(data)
        return r.varint(), r

    def _loop(self):
        try:
            while True:
                pid, r = self._read_packet()
                getattr(self, "_h_" + self.state)(pid, r)
        except Exception as e:  # noqa
            self.closed = repr(e)
            self._event("closed", repr(e))

    def _h_login(self, pid, r):
        if pid == C_LOGIN["compression"]:
            self.threshold = r.varint()
        elif pid == C_LOGIN["finished"]:
            self.uuid = r.uuid()
            self._event("login", str(self.uuid))
            self._send_raw(S_LOGIN["ack"], b"")
            self.state = "config"
        elif pid == C_LOGIN["disconnect"]:
            self._event("disconnect", r.string())
        elif pid == C_LOGIN["custom_query"]:
            mid = r.varint()
            self._send_raw(S_LOGIN["custom_query_answer"], varint(mid) + b"\x00")
        elif pid == C_LOGIN["hello"]:
            self._event("disconnect", "server requires encryption (online mode) - the test client cannot do that")
            raise ConnectionError("encryption")

    def _h_config(self, pid, r):
        if pid == C_CFG["keep_alive"]:
            self._send_raw(S_CFG["keep_alive"], r.take(8))
        elif pid == C_CFG["ping"]:
            self._send_raw(S_CFG["pong"], r.take(4))
        elif pid == C_CFG["known_packs"]:
            n = r.varint()
            packs = [(r.string(), r.string(), r.string()) for _ in range(n)]
            self._send_raw(S_CFG["known_packs"], varint(len(packs)) + b"".join(string(a) + string(b) + string(c) for a, b, c in packs))
        elif pid == C_CFG["finish"]:
            self._send_raw(S_CFG["finish"], b"")
            self.state = "play"
            self._event("config-done", "")
        elif pid == C_CFG["disconnect"]:
            self._event("disconnect", flatten(r.nbt()))

    def _h_play(self, pid, r):
        if pid == C_PLAY["keep_alive"]:
            self._send_raw(S_PLAY["keep_alive"], r.take(8))
        elif pid == C_PLAY["ping"]:
            self._send_raw(S_PLAY["pong"], r.take(4))
        elif pid == C_PLAY["login"]:
            self.entities.clear()
            self.bossbars.clear()
            self.server_switches += 1
            self._event("joined", self.server_switches)
        elif pid == C_PLAY["player_position"]:
            tid = r.varint()
            x, y, z = r.f64(), r.f64(), r.f64()
            r.f64(), r.f64(), r.f64()  # velocity
            yaw, pitch = r.f32(), r.f32()
            self.pos = (x, y, z)
            self.teleported = True
            # 26.3: the confirmation contains the position the client is now at
            self._send_raw(S_PLAY["accept_teleport"], varint(tid) + struct.pack(">dddff", x, y, z, yaw, pitch))
            self._send_raw(S_PLAY["player_loaded"], b"")
            self._event("position", (round(x, 2), round(y, 2), round(z, 2)))
        elif pid == C_PLAY["chunk_batch_finished"]:
            self._send_raw(S_PLAY["chunk_batch_received"], struct.pack(">f", 20.0))
        elif pid == C_PLAY["add_entity"]:
            eid = r.varint()
            r.uuid()
            typ = r.varint()
            x, y, z = r.f64(), r.f64(), r.f64()
            self.entities[eid] = (typ, x, y, z)
            if typ in (MANNEQUIN, TEXT_DISPLAY):
                self._event("add", ("npc" if typ == MANNEQUIN else "text_display", eid, (round(x, 2), round(y, 2), round(z, 2))))
        elif pid == C_PLAY["block_update"]:
            v = struct.unpack(">q", r.take(8))[0]
            x, z, y = v >> 38, (v >> 12) & 0x3FFFFFF, v & 0xFFF
            if z >= 1 << 25: z -= 1 << 26
            if y >= 1 << 11: y -= 1 << 12
            state = r.varint()
            self.blocks[(x, y, z)] = state
            self._event("block", (x, y, z, state))
        elif pid == C_PLAY["section_blocks_update"]:
            # several block changes in one chunk section: long section pos + varint count + varlong (state << 12 | xzy)
            v = struct.unpack(">q", r.take(8))[0]
            sx, sz, sy = v >> 42, (v >> 20) & 0x3FFFFF, v & 0xFFFFF
            if sz >= 1 << 21: sz -= 1 << 22
            if sy >= 1 << 19: sy -= 1 << 20
            for _ in range(r.varint()):
                e = r.varlong()
                state, lx, lz, ly = e >> 12, (e >> 8) & 0xF, (e >> 4) & 0xF, e & 0xF
                pos = (sx * 16 + lx, sy * 16 + ly, sz * 16 + lz)
                self.blocks[pos] = state
                self._event("block", pos + (state,))
        elif pid == C_PLAY["remove_entities"]:
            for _ in range(r.varint()):
                eid = r.varint()
                e = self.entities.pop(eid, None)
                if e and e[0] in (MANNEQUIN, TEXT_DISPLAY):
                    self._event("remove", ("npc" if e[0] == MANNEQUIN else "text_display", eid))
        elif pid == C_PLAY["system_chat"]:
            text = flatten(r.nbt())
            overlay = r.u8()
            self._event("actionbar" if overlay else "chat", text)
            if not overlay:
                self.chat.append(text)
        elif pid in (C_PLAY["player_chat"], C_PLAY["disguised_chat"]):
            self._event("playerchat", "(player chat)")
        elif pid == C_PLAY["tab_list"]:
            self.tablist = (flatten(r.nbt()), flatten(r.nbt()))
            self._event("tablist", self.tablist)
        elif pid == C_PLAY["set_action_bar"]:
            self._event("actionbar", flatten(r.nbt()))
        elif pid == C_PLAY["set_title"]:
            self._event("title", flatten(r.nbt()))
        elif pid == C_PLAY["set_subtitle"]:
            self._event("subtitle", flatten(r.nbt()))
        elif pid == C_PLAY["boss_event"]:
            bid = r.uuid()
            op = r.varint()
            if op in (0, 3):
                title = flatten(r.nbt())
                if self.bossbars.get(bid) != title:
                    self.bossbars[bid] = title
                    self._event("bossbar", title)
            elif op == 1:
                self.bossbars.pop(bid, None)
        elif pid == C_PLAY["start_configuration"]:
            self._send_raw(S_PLAY["configuration_ack"], b"")
            self.state = "config"
            self._event("switching", "")
        elif pid == C_PLAY["disconnect"]:
            self._event("disconnect", flatten(r.nbt()))


if __name__ == "__main__":
    import sys
    c = Client(sys.argv[1] if len(sys.argv) > 1 else "Tester", port=int(sys.argv[2]) if len(sys.argv) > 2 else 25599, verbose=True)
    time.sleep(float(sys.argv[3]) if len(sys.argv) > 3 else 8)
    print("Entities:", {k: v for k, v in c.entities.items() if v[0] in (MANNEQUIN, TEXT_DISPLAY)})
    print("BossBars:", c.bossbars)
    c.close()
