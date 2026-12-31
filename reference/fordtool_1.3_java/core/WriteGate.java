package com.fordtool.escape.core;

import java.io.File;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.LongSupplier;

/**
 * The ONE place where this app may change something in the car: "clear stored fault codes" for the units
 * listed in {@link Unit}. Everything else stays blocked by Elm327's read-only guard.
 *
 * How a clear happens, in this order, and nothing can skip a step:
 *   1. Mechanic mode is unlocked (typed word, optional PIN, times out after 30 minutes, locked when the app closes).
 *   2. prepare(): checks, reads the codes of each chosen unit, saves a full snapshot file (before_clear_*.txt).
 *   3. The mechanic sees the list of codes that will be erased and types CLEAR: confirm() returns a one-time Ticket.
 *   4. execute(): per unit, sets the address, writes an INTENT line to the audit log, sends the request ONCE,
 *      writes a RESULT line, waits, re-reads the codes and says which came back.
 * Airbag, immobiliser, smart key, ECU programming and odometer are not reachable here and never will be.
 */
public final class WriteGate {
    private WriteGate() {
    }

    /** The only control units and requests that can ever be sent as a write. */
    public enum Unit {
        ENGINE("7E0", "04", "Engine / powertrain computer (PCM)", false),
        TRANSAXLE("7E1", "04", "Transaxle computer (TCM, experimental)", true);

        public final String addr, request, title;
        public final boolean experimental;

        Unit(String addr, String request, String title, boolean experimental) {
            this.addr = addr;
            this.request = request;
            this.title = title;
            this.experimental = experimental;
        }

        /** First byte of a positive answer. */
        public int positiveByte() {
            return Integer.parseInt(request.substring(0, 2), 16) + 0x40;
        }

        public static Unit byAddress(String addr) {
            for (Unit u : values()) if (u.addr.equals(addr)) return u;
            return null;
        }
    }

    // ---- unlock state ----

    public static final String UNLOCK_WORD = "MECHANIC", BRAKE_WORD = "TCM", CLEAR_WORD = "CLEAR";
    public static final long UNLOCK_MS = 30 * 60 * 1000L, TICKET_MS = 10 * 60 * 1000L;
    /** Pause between a clear and the re-read of the codes (tests set 0). */
    public static volatile long settleMs = 5000;
    /** Replaceable clock, for tests only. */
    public static volatile LongSupplier clock = System::currentTimeMillis;
    private static volatile long unlockedAt = 0;
    private static volatile boolean brakeOn = false;
    /** Goes up every time Mechanic mode locks: a plan prepared before a lock can never be confirmed after it. */
    private static volatile int lockEpoch = 0;

    public static boolean available() {
        return Files.MECHANIC_ENABLED;
    }

    public static boolean isOn() {
        long at = unlockedAt;
        if (!Files.MECHANIC_ENABLED || at == 0) return false;
        long gone = clock.getAsLong() - at;
        if (gone > UNLOCK_MS || gone < 0) {             // also when the phone clock was set back
            lock();
            return false;
        }
        return true;
    }

    /** Minutes left before Mechanic mode locks itself, 0 if locked. */
    public static int minutesLeft() {
        if (!isOn()) return 0;
        return (int) Math.max(1, (UNLOCK_MS - (clock.getAsLong() - unlockedAt) + 59_999) / 60_000);
    }

    public static synchronized boolean unlock(String typed) {
        if (!Files.MECHANIC_ENABLED || !UNLOCK_WORD.equals(typed == null ? null : typed.trim())) return false;
        unlockedAt = clock.getAsLong();
        brakeOn = false;
        return true;
    }

    /** The brake unit has its own second switch, because its clear request is not yet confirmed on a real car. */
    public static synchronized boolean unlockBrake(String typed) {
        if (!isOn() || !BRAKE_WORD.equals(typed == null ? null : typed.trim())) return false;
        brakeOn = true;
        return true;
    }

    public static boolean brakeAllowed() {
        return isOn() && brakeOn;
    }

    public static synchronized void lock() {
        lockEpoch++;
        unlockedAt = 0;
        brakeOn = false;
    }

    // ---- plan, ticket ----

    public static final class Plan {
        public final Car car;
        public final List<Unit> units = new ArrayList<>();
        /** Codes that will be erased, per unit (stored and pending). */
        public final Map<Unit, List<String>> codes = new LinkedHashMap<>();
        /** Units that were asked for but left out, with the reason. */
        public final Map<Unit, String> skipped = new LinkedHashMap<>();
        public final List<String> warnings = new ArrayList<>();
        public File snapshot;
        public String text = "";
        final long createdAt;
        final int epoch = lockEpoch;
        boolean confirmed;

        Plan(Car car) {
            this.car = car;
            this.createdAt = clock.getAsLong();
        }

        public boolean isEmpty() {
            return units.isEmpty();
        }
    }

    /** Permission to clear the units of one confirmed plan, once each. Only confirm() makes one. */
    public static final class Ticket {
        private final Plan plan;
        private final Set<Unit> allowed = EnumSet.noneOf(Unit.class), used = EnumSet.noneOf(Unit.class);
        private final long expires;

        private Ticket(Plan plan) {
            this.plan = plan;
            allowed.addAll(plan.units);
            expires = clock.getAsLong() + TICKET_MS;
        }

        public Plan plan() {
            return plan;
        }

        /** True once the request for this unit has been handed to the adapter (even if no answer came back). */
        synchronized boolean wasTaken(Unit u) {
            return used.contains(u);
        }

        /** Called by Elm327.writeOnce just before the request goes out. Uses up the permission for that unit. */
        synchronized void take(Unit u) throws Elm327.BlockedRequest {
            if (!isOn()) throw new Elm327.BlockedRequest("Mechanic mode is locked");
            if (clock.getAsLong() > expires) throw new Elm327.BlockedRequest("the confirmation expired; prepare the clear again");
            if (plan.epoch != lockEpoch) throw new Elm327.BlockedRequest("Mechanic mode was locked in between; prepare the clear again");
            if (!allowed.contains(u)) throw new Elm327.BlockedRequest(u.title + " was not confirmed");
            if (u.experimental && !brakeAllowed()) throw new Elm327.BlockedRequest("the transaxle unit switch is off");
            if (!used.add(u)) throw new Elm327.BlockedRequest(u.title + " was already sent once; it is never sent twice");
        }
    }

    // ---- step 2: prepare ----

    /**
     * Checks the conditions, reads the codes and saves the snapshot. Nothing is sent that changes the car.
     * @throws Elm327.BlockedRequest when a clear must not happen at all (the message says why)
     */
    public static Plan prepare(Car car, List<Unit> chosen, boolean tripRunning, Out out) throws IOException {
        Elm327 elm = car.elm;
        if (!Files.MECHANIC_ENABLED) throw new Elm327.BlockedRequest("this build has no Mechanic mode");
        if (!isOn()) throw new Elm327.BlockedRequest("Mechanic mode is locked");
        if (chosen == null || chosen.isEmpty()) throw new Elm327.BlockedRequest("no control unit chosen");
        if (tripRunning) throw new Elm327.BlockedRequest("a trip is being recorded; stop it first (recording means driving)");
        if (!elm.can11) throw new Elm327.BlockedRequest("this car does not use CAN addressing; clearing is not supported");
        if (!elm.craOk) throw new Elm327.BlockedRequest("this adapter cannot filter replies by unit address (no ATCRA), "
                + "so a clear could be answered by the wrong unit; none is sent");
        if (!car.isEscapeHybrid() && !Car.FORD.equals(car.profile))
            throw new Elm327.BlockedRequest("this car is not recognised as a Ford or Mercury, so no clear is allowed. "
                    + "Choose the Ford profile in Settings only if you are sure of the car");
        elm.forgetAddress();
        elm.setEcu("7E0");
        Double kmh = Obd.readPid(elm, 0x0D);
        if (kmh != null && kmh > 0) throw new Elm327.BlockedRequest("the car is moving; park it first");
        Plan plan = new Plan(car);
        if (kmh == null) plan.warnings.add("The car's speed could not be read, so the app cannot check that it stands still. Only go on when it is parked.");
        List<Unit> asked = new ArrayList<>();
        for (Unit u : chosen) if (!asked.contains(u)) asked.add(u);
        List<Unit> use = new ArrayList<>();
        for (Unit u : asked) {
            if (u.experimental && !brakeAllowed()) plan.skipped.put(u, "the transaxle unit switch is off");
            else use.add(u);
        }
        if (use.isEmpty()) throw new Elm327.BlockedRequest("nothing to clear: " + String.join("; ", reasons(plan)));

        Double volts = portVolts(elm);
        if (volts != null && volts < 12.0)
            plan.warnings.add(String.format(Locale.ROOT, "The 12 V supply reads only %.1f V. Codes caused by a weak 12 V "
                    + "battery come straight back; charge or test the 12 V battery first.", volts));

        out.line(Out.HEADING, "Reading every unit's codes and saving a snapshot first...");
        String ts = Files.stamp();
        File snap = new File(car.folder, "before_clear_" + ts + ".txt");
        List<Diag.CodeEntry> entries;
        List<String> unread = new ArrayList<>();
        PrintWriter pw = Files.writer(snap, false);
        try {
            Out file = (style, text) -> pw.println(text);
            file.line("# BEFORE CLEAR snapshot " + Files.now() + " | Ford Tool " + Files.APP_VERSION);
            file.line(car.title());
            file.line("# Written by the app before it clears codes. 'CODE|' and 'UNREAD|' lines are machine-readable.");
            file.line("");
            entries = Diag.dtc(car, file, null, unread);
            for (Diag.CodeEntry ce : entries)
                file.line("CODE|" + ce.addr + "|" + ce.code + "|" + String.join("/", ce.labels));
            for (String u : unread) file.line("UNREAD|" + u);
            file.line("");
            file.line("== READINESS AND SELF-TESTS ==");
            try {
                Diag.test(car, file);
            } catch (IOException e) {
                if ("stopped".equals(e.getMessage())) throw e;
                file.line("(self-tests could not be read: " + e.getMessage() + ")");
            }
            file.line("");
            file.line("== ENGINE FREEZE FRAME (engine unit only) ==");
            try {
                freezeFrame(car, file);
            } catch (IOException e) {
                if ("stopped".equals(e.getMessage())) throw e;
                file.line("(freeze frame could not be read: " + e.getMessage() + ")");
            }
            if (car.isEscapeHybrid()) {
                file.line("");
                file.line("== HYBRID SYSTEM ==");
                try {
                    Diag.hybrid(car, file);
                } catch (IOException e) {
                    if ("stopped".equals(e.getMessage())) throw e;
                    file.line("(hybrid values could not be read: " + e.getMessage() + ")");
                }
            }
            file.line("");
            file.line("12V at the adapter: " + (volts == null ? "not read" : String.format(Locale.ROOT, "%.1f V", volts)));
            pw.flush();
            if (pw.checkError()) throw new IOException("the snapshot could not be written (storage full?); nothing was cleared");
        } finally {
            pw.close();
        }
        if (!snap.exists() || snap.length() == 0 || snapFailed(snap))
            throw new IOException("the snapshot could not be saved (storage full?); nothing was cleared");
        plan.snapshot = snap;
        AuditLog.append(car.folder, car.vin, "SNAPSHOT", "", "", "", "", "", snap.getName());

        for (Unit u : use) {
            if (unread.contains(u.addr)) {
                plan.skipped.put(u, "it did not answer a code request, so its codes cannot be listed or saved");
                continue;
            }
            List<String> list = new ArrayList<>();
            for (Diag.CodeEntry ce : entries)
                if (u.addr.equals(ce.addr) && !(ce.labels.size() == 1 && ce.labels.contains("permanent"))
                        && !list.contains(ce.code)) list.add(ce.code);
            if (list.isEmpty()) {
                plan.skipped.put(u, "no codes are stored, so there is nothing to clear");
                continue;
            }
            plan.units.add(u);
            plan.codes.put(u, list);
        }
        if (plan.units.isEmpty()) {
            plan.text = "Nothing to clear: " + String.join("; ", reasons(plan)) + ".";
            AuditLog.append(car.folder, car.vin, "BLOCKED", "", "", "", "", "", "nothing to clear: " + String.join("; ", reasons(plan)));
            return plan;
        }
        List<String> danger = new ArrayList<>();
        for (List<String> l : plan.codes.values())
            for (String c : l) {
                DtcExplain.Info ex = DtcExplain.get(c);
                if (ex != null && ex.driveLevel >= 4 && !danger.contains(c)) danger.add(c);
            }
        if (!danger.isEmpty()) {
            boolean hv = false;
            for (String c : danger) if (java.util.Arrays.asList(Findings.HV_DANGER).contains(c)) hv = true;
            plan.warnings.add(0, "DANGER: " + String.join(", ", danger) + (hv ? " is a high-voltage fault. " : " is a \"do not drive\" fault. ")
                    + "Erasing it does not remove the danger, and it can let the car start again. Do not drive" + (hv ? " and do not touch orange cables" : "")
                    + " until a technician has found and repaired the cause. Clear it only after the repair.");
        }
        if (plan.units.contains(Unit.ENGINE))
            plan.warnings.add("Clearing the engine unit also erases its freeze frame and resets the readiness monitors "
                    + "(they need several days of mixed driving to complete again).");
        if (plan.units.contains(Unit.TRANSAXLE))
            plan.warnings.add("EXPERIMENTAL: the transaxle computer's clear request has not been confirmed on a real Escape Hybrid. "
                    + "It also erases that unit's own freeze frame. A real fault can come back at once, or only after days. Read the car with FORScan first if you can.");
        for (String u : unread)
            if (u.endsWith(Diag.OWN_LIST) || u.startsWith("7E1") || u.startsWith("745")) {
                plan.warnings.add("Not every hybrid code could be read (" + String.join(", ", unread) + "). A clear can erase a code nobody has seen yet: "
                        + "if 'Stop safely now' or the red triangle has been on, have the car read with FORScan first.");
                break;
            }
        plan.warnings.add("Park the car in P with the handbrake on. If a unit refuses, try again once with the car "
                + "in the other state (key at RUN without starting, or READY with the green car symbol).");
        plan.warnings.add("This only erases stored codes. It does not repair anything. If the fault is still there the "
                + "code returns and the warning light comes back.");
        plan.text = describe(plan);
        return plan;
    }

    private static boolean snapFailed(File f) {
        return !f.canRead();
    }

    private static List<String> reasons(Plan p) {
        List<String> r = new ArrayList<>();
        for (Map.Entry<Unit, String> e : p.skipped.entrySet()) r.add(e.getKey().title + ": " + e.getValue());
        return r;
    }

    static String describe(Plan plan) {
        StringBuilder sb = new StringBuilder();
        sb.append("These codes will be ERASED from the car:\n");
        for (Unit u : plan.units) {
            sb.append("\n").append(u.title).append(" (").append(u.addr).append(")\n  ")
                    .append(String.join(", ", plan.codes.get(u))).append("\n");
        }
        for (Map.Entry<Unit, String> e : plan.skipped.entrySet())
            sb.append("\nLeft out: ").append(e.getKey().title).append(" (").append(e.getValue()).append(")\n");
        sb.append("\nA snapshot of everything readable is saved first: ").append(plan.snapshot.getName()).append("\n");
        for (String w : plan.warnings) sb.append("\n- ").append(w);
        return sb.toString();
    }

    private static void freezeFrame(Car car, Out out) throws IOException {
        Elm327 elm = car.elm;
        elm.setEcu("7E0");
        byte[] r = elm.query("020200");
        if (Elm327.startsWith(r, 0x42, 0x02, 0x00) && r.length >= 5 && (r[3] != 0 || r[4] != 0)) {
            out.line("Freeze frame (snapshot when " + Obd.decodeDtc(r[3] & 0xFF, r[4] & 0xFF) + " was stored):");
            for (int p : Obd.supported01(elm, "7E0")) {
                Obd.Pid pid = Obd.PIDS.get(p);
                if (pid == null) continue;
                Double v = Obd.readPid(elm, p, 2, 0);
                if (v != null) out.line(String.format(Locale.ROOT, "  %-28s %10.2f %s", pid.name, v, pid.unit));
            }
        } else out.line("none stored (engine unit only; the transaxle and battery units keep their own)");
    }

    /** The voltage the adapter sees at the OBD port ("12.6V"), or null. */
    public static Double portVolts(Elm327 elm) {
        try {
            String s = elm.adapterInfo("ATRV").toUpperCase(Locale.ROOT).replace("V", "").trim();
            return Double.parseDouble(s);
        } catch (IOException | NumberFormatException e) {
            return null;
        }
    }

    // ---- step 3: confirm ----

    /** Returns a one-time ticket, or null if the typed word is wrong, the plan is empty/old, or the mode is locked. */
    public static synchronized Ticket confirm(Plan plan, String typed) {
        if (plan == null || plan.isEmpty() || plan.confirmed || !isOn()) return null;
        if (plan.epoch != lockEpoch) return null;       // prepared before Mechanic mode was last locked
        if (!CLEAR_WORD.equals(typed == null ? null : typed.trim())) return null;
        if (clock.getAsLong() - plan.createdAt > TICKET_MS) return null;
        plan.confirmed = true;
        return new Ticket(plan);
    }

    // ---- step 4: execute ----

    public enum Status {ACCEPTED, REFUSED, NO_ANSWER, NOT_SENT}

    public static final class UnitResult {
        public final Unit unit;
        public Status status = Status.NOT_SENT;
        public String reply = "", note = "";
        public List<String> before = new ArrayList<>(), after = new ArrayList<>(), back = new ArrayList<>(), added = new ArrayList<>();
        public boolean rereadFailed;
        /** The own (or pending) list could not be read again after the clear. */
        public boolean partial;

        UnitResult(Unit u) {
            unit = u;
        }
    }

    public static final class Result {
        public final List<UnitResult> units = new ArrayList<>();

        public int sent() {
            int n = 0;
            for (UnitResult u : units) if (u.status != Status.NOT_SENT) n++;
            return n;
        }
    }

    static String nrcText(int nrc) {
        switch (nrc) {
            case 0x10: return "general reject";
            case 0x11: return "service not supported by this unit";
            case 0x12: return "sub-function not supported";
            case 0x13: return "wrong message length";
            case 0x22: return "conditions not correct (try the other car state: ON or READY, or stop the engine / park)";
            case 0x31: return "request out of range";
            case 0x33: return "security access denied";
            case 0x7E: return "not supported in the current session";
            default: return String.format(Locale.ROOT, "refused (code %02X)", nrc);
        }
    }

    public static Result execute(Car car, Ticket ticket, Out out) throws IOException {
        if (ticket == null) throw new Elm327.BlockedRequest("a clear needs a confirmed ticket");
        Plan plan = ticket.plan();
        // The ticket belongs to the car (and the adapter session) it was confirmed for; never to whatever is connected later.
        if (car == null || plan.car != car || plan.car.elm != car.elm
                || !java.util.Objects.equals(plan.car.vin, car.vin))
            throw new Elm327.BlockedRequest("this confirmation was for a different car or connection: prepare the clear again");
        Elm327 elm = car.elm;
        Result res = new Result();
        for (Unit u : plan.units) res.units.add(new UnitResult(u));
        for (UnitResult ur : res.units) {
            Unit u = ur.unit;
            ur.before = new ArrayList<>(plan.codes.get(u));
            out.line(Out.HEADING, u.title + " (" + u.addr + ")");
            if (elm.cancelled) {
                ur.note = "not sent: stopped";
                out.line(Out.WARN, "  not sent: stopped before this unit. Nothing was cleared here.");
                safeAudit(car, "BLOCKED", u, "", ur.note);
                continue;
            }
            String no = whyNotNow(car, ur);
            if (no != null) {
                ur.note = "not sent: " + no;
                out.line(Out.URGENT, "  NOT sent: " + no);
                safeAudit(car, "BLOCKED", u, "", ur.note);
                continue;
            }
            try {
                elm.setEcu(u.addr);                   // sets the address again and checks it below
            } catch (IOException e) {
                ur.note = "not sent: " + e.getMessage();
                out.line(Out.WARN, "  not sent: " + e.getMessage());
                continue;
            }
            if (!u.addr.equals(elm.cur)) {
                ur.note = "not sent: the unit address was not set";
                out.line(Out.WARN, "  not sent: the unit address could not be set");
                continue;
            }
            try {
                AuditLog.append(car.folder, car.vin, "INTENT", u.addr, u.request, "", String.join(",", ur.before), "",
                        "about to send once; snapshot " + plan.snapshot.getName());
            } catch (IOException e) {
                ur.note = "not sent: the audit log could not be written";
                out.line(Out.URGENT, "  NOT sent: the audit log could not be written (" + e.getMessage() + ")");
                continue;
            }
            byte[] r;
            try {
                r = elm.writeOnce(ticket, u, 8000);
            } catch (Elm327.BlockedRequest b) {
                ur.note = "not sent: " + b.getMessage();
                out.line(Out.URGENT, "  NOT sent: " + b.getMessage());
                safeAudit(car, "BLOCKED", u, "", ur.note);
                continue;
            } catch (IOException io) {
                // The request may already have reached the car: never report this as "nothing cleared".
                boolean sent = ticket.wasTaken(u) && elm.writeSent;
                ur.status = sent ? Status.NO_ANSWER : Status.NOT_SENT;
                ur.note = sent ? "UNKNOWN: the link failed or was stopped after the request was handed to the adapter ("
                        + io.getMessage() + "). It may have reached the car; read the codes again to see"
                        : "not sent: " + io.getMessage();
                out.line(Out.URGENT, "  " + ur.note);
                safeAudit(car, sent ? "RESULT" : "BLOCKED", u, "", ur.note);
                continue;
            }
            ur.reply = Elm327.hex(r, true);
            if (r.length == 0) {
                ur.status = Status.NO_ANSWER;
                ur.note = "NO ANSWER (the request was sent once and is not repeated; the unit's state is unknown)";
            } else if ((r[0] & 0xFF) == u.positiveByte()) {
                ur.status = Status.ACCEPTED;
                ur.note = "ACCEPTED";
            } else if ((r[0] & 0xFF) == 0x7F && r.length >= 3) {
                ur.status = Status.REFUSED;
                ur.note = "REFUSED: " + nrcText(r[2] & 0xFF);
            } else {
                ur.status = Status.NO_ANSWER;
                ur.note = "UNCLEAR reply " + ur.reply + " (not repeated)";
            }
            safeAudit(car, "RESULT", u, ur.reply, ur.note);
            if (ur.status == Status.ACCEPTED) {
                out.line(Out.GOOD, "  the unit accepted the clear request. Waiting, then reading its codes again...");
                if (!pause(elm, settleMs)) {
                    ur.note += "; stopped before the re-read";
                    ur.rereadFailed = true;
                    safeAudit(car, "RESULT", u, ur.reply, "ACCEPTED; stopped before the re-read: codes not checked");
                } else {
                    try {
                        reread(car, ur);
                    } catch (IOException e) {
                        ur.rereadFailed = true;
                        ur.note += "; re-read failed: " + e.getMessage();
                        safeAudit(car, "RESULT", u, ur.reply, "ACCEPTED; re-read failed: " + e.getMessage());
                    }
                }
            } else out.line(ur.status == Status.REFUSED ? Out.WARN : Out.URGENT, "  " + ur.note);
            if (ur.status == Status.ACCEPTED && !ur.rereadFailed) {
                if (ur.after.isEmpty() && ur.partial)
                    out.line(Out.WARN, "  the standard list is empty now, but Ford's own list of this unit could not be read again: not confirmed. Read the codes again.");
                else if (ur.after.isEmpty()) out.line(Out.GOOD, "  codes now: none. Cleared.");
                else {
                    if (!ur.back.isEmpty())
                        out.line(Out.URGENT, "  came back at once: " + String.join(", ", ur.back)
                                + "  (the fault is still present, or this unit does not erase that code with the standard clear request)");
                    if (!ur.added.isEmpty())
                        out.line(Out.WARN, "  new since the snapshot: " + String.join(", ", ur.added));
                }
            } else if (ur.status == Status.ACCEPTED)
                out.line(Out.WARN, elm.cancelled ? "  stopped before the re-read: its codes are unknown. Read the codes again."
                        : "  the unit did not answer the re-read: its codes are unknown. Read the codes again.");
        }
        out.line("");
        int accepted = 0;
        for (UnitResult ur : res.units) if (ur.status == Status.ACCEPTED) accepted++;
        out.line(accepted > 0 ? Out.HEADING : Out.WARN, accepted + " of " + res.units.size() + " unit(s) accepted the request.");
        if (accepted > 0)
            out.line("Next: turn the car OFF, then back to READY, and use 'After-repair check' to see which codes return "
                    + "and what the readiness monitors say. A code that comes back means the fault is real.");
        return res;
    }

    /** Checked again right before every request: the car must stand still, and the unit must still hold exactly the confirmed codes. */
    private static String whyNotNow(Car car, UnitResult ur) {
        try {
            car.elm.forgetAddress();
            car.elm.setEcu("7E0");
            Double kmh = Obd.readPid(car.elm, 0x0D);
            if (kmh != null && kmh > 0) return "the car is moving; park it first";
            Map<String, List<String>> res = Obd.readCodes(car.elm, ur.unit.addr);
            List<String> extra = new ArrayList<>();
            for (Map.Entry<String, List<String>> m : res.entrySet())
                if (!m.getKey().equals("permanent"))
                    for (String c : m.getValue()) if (!ur.before.contains(c) && !c.equals("P1000") && !extra.contains(c)) extra.add(c);
            if (!extra.isEmpty()) return "a code you have not seen yet is stored now (" + String.join(", ", extra) + "); prepare the clear again";
            return null;
        } catch (IOException e) {
            return e.getMessage();
        }
    }

    private static void safeAudit(Car car, String event, Unit u, String reply, String note) {
        try {
            AuditLog.append(car.folder, car.vin, event, u.addr, u.request, reply, "", "", note);
        } catch (IOException e) {
            // the request was already decided; the screen already shows the outcome
        }
    }

    /** Waits up to ms, returning false if Stop was pressed. */
    static boolean pause(Elm327 elm, long ms) {
        long end = System.nanoTime() + ms * 1_000_000L;
        while (System.nanoTime() < end) {
            if (elm.cancelled) return false;
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return !elm.cancelled;
    }

    private static void reread(Car car, UnitResult ur) throws IOException {
        Map<String, List<String>> res = Obd.readCodes(car.elm, ur.unit.addr);
        if (!res.containsKey("stored")) {
            ur.rereadFailed = true;
            safeAudit(car, "RESULT", ur.unit, "", "re-read failed: the unit gave no stored-code list");
            return;
        }
        List<String> now = new ArrayList<>(res.get("stored"));
        if (res.get("own") != null) for (String c : res.get("own")) if (!now.contains(c)) now.add(c);
        now.remove("P1000");                             // the car sets it after every clear; it is not a fault
        List<String> pend = res.get("pending");
        if (pend != null) for (String c : pend) if (!now.contains(c)) now.add(c);
        ur.after = now;
        ur.partial = !car.elm.ownListRead.contains(ur.unit.addr) || car.elm.pendingLost.contains(ur.unit.addr);
        for (String c : now) (ur.before.contains(c) ? ur.back : ur.added).add(c);
        try {
            AuditLog.append(car.folder, car.vin, "RESULT", ur.unit.addr, ur.unit.request, ur.reply,
                    String.join(",", ur.before), String.join(",", now),
                    "ACCEPTED; re-read: " + (now.isEmpty() ? ur.partial ? "standard list empty, own list NOT read" : "no codes" : ur.back.isEmpty() ? "only new codes" : "came back: " + String.join(",", ur.back)));
        } catch (IOException e) {
            // already logged the accepted line
        }
    }

    // ---- snapshot reading, for the after-repair check ----

    /** Codes saved in the newest before_clear snapshot of a car folder: unit address -> codes; null if none. */
    public static Map<String, List<String>> lastSnapshotCodes(File carFolder, String[] whenAndName) {
        File[] files = carFolder.listFiles((d, n) -> n.matches("before_clear_\\d{8}_\\d{6}\\.txt"));
        if (files == null || files.length == 0) return null;
        File best = files[0];
        for (File f : files) if (f.getName().compareTo(best.getName()) > 0) best = f;
        Map<String, List<String>> m = new LinkedHashMap<>();
        try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(
                new java.io.FileInputStream(best), java.nio.charset.StandardCharsets.UTF_8))) {
            String l;
            while ((l = r.readLine()) != null) {
                if (!l.startsWith("CODE|")) continue;
                String[] p = l.split("\\|", -1);
                if (p.length >= 3) m.computeIfAbsent(p[1], k -> new ArrayList<>()).add(p[2]);
            }
        } catch (IOException e) {
            return null;
        }
        if (whenAndName != null && whenAndName.length >= 2) {
            whenAndName[0] = best.getName().replaceAll("before_clear_(\\d{4})(\\d{2})(\\d{2})_(\\d{2})(\\d{2})(\\d{2})\\.txt", "$1-$2-$3 $4:$5:$6");
            whenAndName[1] = best.getName();
        }
        return m;
    }
}
