package com.fordtool.escape.core;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Talks to an ELM327-compatible adapter (such as the KONNWEI KW906).
 * READ-ONLY BY DESIGN: every request is checked against a list of read services
 * before it is sent, so the app cannot clear codes, write settings or run tests
 * that switch parts on.
 * The only exception is {@link #writeOnce}: it sends one of the fixed clear-codes requests listed in
 * {@link WriteGate.Unit}, and only with a one-time ticket that the locked Mechanic mode hands out after
 * the typed confirmation. checkCommand and query() still refuse every write.
 */
public class Elm327 {

    public interface Recorder {
        void record(String ecu, String request, byte[] reply);
    }

    /** Service number -> what it reads. Anything not listed is refused. */
    public static final String[][] READ_SERVICES = {
            {"01", "current data"}, {"02", "freeze frame"}, {"03", "stored codes"},
            {"06", "self-test results"}, {"07", "pending codes"}, {"09", "vehicle information"},
            {"0A", "permanent codes"}, {"13", "codes (KWP)"}, {"17", "code status (KWP)"},
            {"18", "codes by status (KWP)"}, {"1A", "control unit identification"},
            {"19", "codes (newer Ford units)"}, {"22", "data by identifier (Ford hybrid data)"},
    };

    public static class BlockedRequest extends IOException {
        private static final long serialVersionUID = 1L;

        public BlockedRequest(String msg) {
            super(msg);
        }
    }

    private final Link link;
    public boolean can11 = false;
    public String cur = null;
    public boolean craOk = true, fcOk = true;
    private boolean fcSet = false;
    /** Set when units outside 7E0-7E7 only answer with the older filter commands (ATCF / ATCM); see Diag.probeBattery. */
    public boolean oldFilter = false;
    /** "unit code" -> status byte the unit gave with its own code list (service 18 or 19), and the units that gave such a list. */
    public final java.util.Map<String, Integer> codeStatus = new java.util.concurrent.ConcurrentHashMap<>();
    public final java.util.Set<String> ownListRead = java.util.concurrent.ConcurrentHashMap.newKeySet();
    /** Unit -> its refusal of the own-code-list request, as received. */
    /** Units whose pending list (07) got lost twice although they answer; and whether the last code request was refused (7F). */
    public final java.util.Set<String> pendingLost = java.util.concurrent.ConcurrentHashMap.newKeySet();
    boolean lastRefused;
    /** True once a request that changes the car was really put on the wire by the last writeOnce. */
    volatile boolean writeSent;
    public final java.util.Map<String, String> ownListRefusal = new java.util.concurrent.ConcurrentHashMap<>();
    public final List<Recorder> recorders = new CopyOnWriteArrayList<>();
    public volatile boolean cancelled = false;
    /** Requests in a row that got no '>' prompt at all (a hung adapter, not a silent car). */
    private volatile int noPrompt = 0;
    public static final int NO_PROMPT_LIMIT = 3;
    /** How many unanswered requests in a row end the connection (1 for a final read after Stop). */
    public volatile int noPromptLimit = NO_PROMPT_LIMIT;

    public Elm327(Link link) {
        this.link = link;
    }

    public Link link() {
        return link;
    }

    public static boolean isReadService(int svc) {
        for (String[] s : READ_SERVICES) if (Integer.parseInt(s[0], 16) == svc) return true;
        return false;
    }

    /** The only adapter (AT) commands the app may send: setup, identification and addressing. */
    private static final java.util.regex.Pattern SAFE_AT = java.util.regex.Pattern.compile(
            "AT(Z|I|RV|DPN?|E0|L0|S0|H[01]|CAF1|SPA?[0-9A-C]|SH[0-7][0-9A-F]{2}|CRA[0-7][0-9A-F]{2}|C[FM][0-7][0-9A-F]{2}"
                    + "|FCSH[0-7][0-9A-F]{2}|FCSD[0-9A-F]{2,10}|FCSM[0-2]|ST[0-9A-F]{2})");

    /** A control unit address the app may aim requests at (11-bit CAN, 0x000-0x7FF). */
    public static boolean validAddress(String addr) {
        return addr != null && addr.matches("[0-7][0-9A-F]{2}");
    }

    /** Everything sent to the adapter passes here: a listed AT command or a read request, nothing else. */
    static void checkCommand(String c) throws BlockedRequest {
        if (c == null || c.isEmpty()) throw new BlockedRequest("empty command (the adapter would repeat the last one)");
        if (c.startsWith("AT")) {
            if (!SAFE_AT.matcher(c).matches()) throw new BlockedRequest("'" + c + "' is not an allowed adapter command");
        } else checkReadOnly(c);
    }

    public static void checkReadOnly(String req) throws BlockedRequest {
        if (!req.matches("([0-9A-F]{2})+"))
            throw new BlockedRequest("'" + req + "' is not a hex request");
        if (!isReadService(Integer.parseInt(req.substring(0, 2), 16)))
            throw new BlockedRequest("'" + req + "' is not a read request; this app only reads");
    }

    /** Sends one command and returns the reply lines (without the echo and the '>' prompt). */
    public List<String> cmd(String c, int timeoutMs) throws IOException {
        checkCommand(c);
        if (cancelled) throw new IOException("stopped");
        return send(c, timeoutMs, true);
    }

    /** True if the last request got the adapter's '>' prompt (it answered, even if only "NO DATA"). */
    public boolean lastAnswered() {
        return noPrompt == 0;
    }

    private synchronized List<String> send(String c, int timeoutMs, boolean cancellable) throws IOException {
        byte[] buf = new byte[512];
        while (link.poll(buf) > 0) { /* drop anything left over */ }
        link.send((c + "\r").getBytes(StandardCharsets.US_ASCII));
        ByteArrayOutputStream got = new ByteArrayOutputStream();
        long end = System.nanoTime() + timeoutMs * 1_000_000L;
        boolean prompt = false;
        long started = System.nanoTime();
        while (System.nanoTime() < end && !prompt) {
            if (cancellable && cancelled) {           // Stop works mid-wait
                if (System.nanoTime() - started > 2_000_000_000L) noPrompt++;   // already waited long: not answering
                throw new IOException("stopped");
            }
            int n = link.poll(buf);
            if (n > 0) {
                for (int i = 0; i < n; i++) {
                    if (buf[i] == '>') prompt = true;
                    else got.write(buf[i]);
                }
            } else {
                try {
                    Thread.sleep(4);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("interrupted");
                }
            }
        }
        if (prompt) noPrompt = 0;
        else if (++noPrompt >= noPromptLimit)         // a car that is off still gets "NO DATA" and a prompt
            throw new IOException("the adapter stopped answering (no reply at all to " + noPrompt + " requests in a row)");
        String raw = new String(got.toByteArray(), StandardCharsets.US_ASCII);
        List<String> lines = new ArrayList<>();
        for (String l : raw.replace("\n", "\r").split("\r")) {
            l = l.trim();
            if (!l.isEmpty() && !l.equalsIgnoreCase(c)) lines.add(l);
        }
        return lines;
    }

    public List<String> cmd(String c) throws IOException {
        return cmd(c, 8000);
    }

    private static boolean anyContains(List<String> lines, String... words) {
        for (String l : lines) for (String w : words) if (l.contains(w)) return true;
        return false;
    }

    public void init(String protocol) throws IOException {
        // A silent adapter fails within a few seconds instead of waiting through every timeout.
        if (cmd("ATZ", 4000).isEmpty()) {
            if (cmd("ATI", 3000).isEmpty())
                throw new IOException("The adapter did not answer. Check it is plugged in (its light is on), the car is "
                        + "ON or READY, and no other OBD app is connected to it.");
            cmd("ATD");                 // the reset was lost: at least forget the address left from before
        }
        for (String c : new String[]{"ATE0", "ATL0", "ATS0", "ATH0", "ATCAF1"}) cmd(c);
        cmd("ATSP" + protocol);
        List<String> out = cmd("0100", 20000);
        if (out.isEmpty() || anyContains(out, "UNABLE", "NO DATA", "ERROR"))
            throw new IOException("The adapter answers, but the car does not. Turn the car to READY "
                    + "(or ON) and check the adapter is pushed fully into the port.");
        List<String> dpn = cmd("ATDPN");
        for (int i = 0; i < 2 && (dpn.isEmpty() || !dpn.get(0).matches("A?[0-9A-C]")); i++) dpn = cmd("ATDPN");
        String proto = dpn.isEmpty() ? "0" : dpn.get(0).replace("A", "");
        can11 = proto.equals("6") || proto.equals("8");
        if (!proto.matches("[1-9A-C]")) {                     // the number never came: ask for the name instead
            String name = String.join(" ", cmd("ATDP")).toUpperCase(Locale.ROOT);
            can11 = name.contains("CAN") && name.contains("11/");
        }
    }

    public String adapterInfo(String atCmd) throws IOException {
        return String.join(" ", cmd(atCmd));
    }

    /**
     * Sends an addressing command until the adapter says OK. Without that the next request could reach another unit, so it throws.
     * optional: false is returned when the adapter does not know the command ("?").
     */
    private boolean confirmed(String at, boolean optional) throws IOException {
        for (int i = 0; i < 3; i++) {
            List<String> r = cmd(at);
            if (r.contains("OK")) return true;
            if (optional && anyContains(r, "?")) return false;
        }
        throw new IOException("the adapter did not confirm the control unit address");
    }

    /** The next setEcu sends the address again, for example when the adapter may have reset itself. */
    void forgetAddress() {
        cur = null;
    }

    /** Aims requests at one control unit (11-bit CAN cars). */
    public void setEcu(String addr) throws IOException {
        if (!can11 || addr.equals(cur)) return;      // non-CAN cars use one "default" address: nothing to send
        if (!validAddress(addr)) throw new BlockedRequest("'" + addr + "' is not a control unit address");
        cur = null;        // unknown until every step below is done: a Stop in the middle must not leave a stale address
        confirmed("ATSH" + addr, false);
        String reply = String.format(Locale.ROOT, "%03X", Integer.parseInt(addr, 16) + 8);
        if (craOk && !confirmed("ATCRA" + reply, true)) craOk = false;
        if (oldFilter && !addr.matches("7E[0-7]")) {
            cmd("ATCF" + reply);
            cmd("ATCM7FF");
        }
        if (fcOk) {
            if (anyContains(cmd("ATFCSH" + addr), "?")) fcOk = false;
            else if (!fcSet) {
                cmd("ATFCSD300000");
                cmd("ATFCSM1");
                fcSet = true;
            }
        }
        cur = addr;
    }

    private volatile boolean fastOn = false;

    /** Shorter adapter wait for silent addresses. Always pair fast(true) with restoreTimeout() in a finally. */
    public void fast(boolean on) throws IOException {
        if (on) fastOn = true;
        cmd(on ? "ATST19" : "ATST32");
        if (!on) fastOn = false;
    }

    /** Puts the adapter's normal reply wait back, even after Stop or an error. Never throws. */
    public void restoreTimeout() {
        if (!fastOn) return;
        try {
            send("ATST32", 3000, false);
            fastOn = false;
        } catch (IOException ignored) {
            // the link is gone; nothing to restore
        }
    }

    public byte[] query(String req) throws IOException {
        return query(req, 8000);
    }

    public byte[] query(String req, int timeoutMs) throws IOException {
        req = req.toUpperCase(Locale.ROOT).replace(" ", "");
        checkReadOnly(req);
        byte[] r = exchange(req, timeoutMs, false);
        if (can11 && !answers(r, req)) {          // a late reply to an earlier request (seen on a real car): never use it, ask again
            try {
                Thread.sleep(150);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted");
            }
            r = exchange(req, timeoutMs, false);
            if (!answers(r, req)) return new byte[0];
        }
        return r;
    }

    /** False when a reply belongs to another request. An empty reply is "no answer", not a wrong one. */
    static boolean answers(byte[] r, String req) {
        if (r.length == 0) return true;
        int svc = Integer.parseInt(req.substring(0, 2), 16);
        if (u(r, 0) == 0x7F) return r.length < 2 || u(r, 1) == svc;
        if (u(r, 0) != svc + 0x40) return false;
        int echo = svc == 0x22 ? 2 : svc == 0x01 || svc == 0x02 || svc == 0x06 || svc == 0x09 || svc == 0x1A ? 1 : 0;
        for (int i = 1; i <= echo && i < r.length && 2 * i + 2 <= req.length(); i++)
            if (u(r, i) != Integer.parseInt(req.substring(2 * i, 2 * i + 2), 16)) return false;
        return true;
    }

    /** The adapter's own words for one request, for the connection report (query() hides texts such as CAN ERROR). */
    String rawText(String req) throws IOException {
        List<String> l = cmd(req, 4000);
        return l.isEmpty() ? "(nothing)" : String.join(" / ", l);
    }

    /**
     * Sends one fixed clear-codes request to the unit the ticket was confirmed for, ONCE, and returns the
     * reply. The only way past the read-only guard: the ticket must be valid and unused for this unit, the
     * unit address must already be set (never the broadcast address), and the request is the one listed
     * for that unit in WriteGate.Unit. A request that gets no answer is never repeated.
     */
    public byte[] writeOnce(WriteGate.Ticket ticket, WriteGate.Unit unit, int timeoutMs) throws IOException {
        if (ticket == null || unit == null) throw new BlockedRequest("a write needs a confirmed ticket");
        if (ticket.plan().car == null || ticket.plan().car.elm != this)
            throw new BlockedRequest("this confirmation was made for a different adapter connection; prepare the clear again");
        if (!can11 || !craOk) throw new BlockedRequest("the adapter cannot aim and filter replies by unit address; "
                + "a write could be answered by the wrong unit, so none is sent");
        if (!unit.addr.equals(cur)) throw new BlockedRequest("the unit address " + unit.addr + " is not set on the adapter");
        if (cancelled) throw new IOException("stopped");   // checked first: a stopped job must not use up the ticket
        writeSent = false;
        ticket.take(unit);                // throws unless this unit is confirmed, unused and Mechanic mode is on
        // Re-aim the adapter right before sending (an adapter that fell back to its default header would
        // otherwise send the request to every unit as 7DF). If this fails, nothing is sent.
        String want = unit.addr;
        cur = null;
        setEcu(want);
        if (!want.equals(cur) || !craOk) throw new BlockedRequest("the unit address could not be set again just before the write; nothing was sent");
        writeSent = true;
        return exchange(unit.request, timeoutMs, true);
    }

    private byte[] exchange(String req, int timeoutMs, boolean write) throws IOException {
        List<String> out;
        if (write) {
            if (cancelled) throw new IOException("stopped");
            out = send(req, timeoutMs, true);
        } else out = cmd(req, timeoutMs);
        ByteArrayOutputStream single = new ByteArrayOutputStream(), multi = new ByteArrayOutputStream();
        int expected = -1, lengthLines = 0, nextFrame = 0;
        boolean framesOk = true, anyFrame = false;
        for (String l : out) {
            if (anyContains(java.util.Collections.singletonList(l),
                    "NO DATA", "UNABLE", "ERROR", "SEARCHING", "STOPPED", "BUFFER", "?")) continue;
            l = l.replace(" ", "");
            if (l.matches("[0-9A-F]{3}")) {      // multi-frame length line: the frames follow
                if (++lengthLines > 1 || anyFrame) framesOk = false;
                expected = Integer.parseInt(l, 16);
                continue;
            }
            int colon = l.indexOf(':');
            boolean frame = colon >= 0;
            String idx = frame ? l.substring(0, colon) : "";
            if (frame) l = l.substring(colon + 1);
            if (l.length() % 2 != 0 || !l.matches("[0-9A-F]*")) continue;
            if (!frame && l.matches("7F[0-9A-F]{2}78")) continue;    // "busy, answer follows": not the answer itself
            if (frame) {                          // frames must come as 0, 1, 2 ... F, 0 ... with none lost or repeated
                anyFrame = true;
                if (!idx.matches("[0-9A-F]") || Integer.parseInt(idx, 16) != nextFrame) framesOk = false;
                nextFrame = (nextFrame + 1) % 16;
            }
            ByteArrayOutputStream to = frame ? multi : single;
            for (int i = 0; i < l.length(); i += 2)
                to.write(Integer.parseInt(l.substring(i, i + 2), 16));
        }
        byte[] m = multi.toByteArray();
        if (anyFrame && (expected < 0 || !framesOk)) m = new byte[0];   // length line or a frame lost: data would shift
        if (expected >= 0 && m.length > expected) m = java.util.Arrays.copyOf(m, expected);   // drop padding
        if (expected >= 0 && m.length < expected) m = new byte[0];   // a frame was lost or garbled: the rest would be shifted
        single.write(m, 0, m.length);
        byte[] r = single.toByteArray();
        for (Recorder rec : recorders) rec.record(cur == null ? "default" : cur, req, r);
        return r;
    }

    public void close() {
        link.close();
    }

    // ---- small byte helpers used everywhere ----

    public static int u(byte[] b, int i) {
        return b[i] & 0xFF;
    }

    public static boolean startsWith(byte[] r, int... head) {
        if (r.length < head.length) return false;
        for (int i = 0; i < head.length; i++) if ((r[i] & 0xFF) != head[i]) return false;
        return true;
    }

    /** Index of the byte sequence head in r, or -1. */
    public static int find(byte[] r, int... head) {
        outer:
        for (int i = 0; i + head.length <= r.length; i++) {
            for (int j = 0; j < head.length; j++) if ((r[i + j] & 0xFF) != head[j]) continue outer;
            return i;
        }
        return -1;
    }

    public static boolean positive(byte[] r, String req) {
        return r.length > 0 && (r[0] & 0xFF) == Integer.parseInt(req.substring(0, 2), 16) + 0x40;
    }

    public static String hex(byte[] r, boolean spaced) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < r.length; i++) {
            if (spaced && i > 0) sb.append(' ');
            sb.append(String.format(Locale.ROOT, "%02X", r[i] & 0xFF));
        }
        return sb.toString();
    }
}
