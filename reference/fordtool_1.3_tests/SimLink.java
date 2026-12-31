package sim;

import com.fordtool.escape.core.Link;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** A simulated KW906 adapter plugged into a made-up 2007 Escape Hybrid, speaking ELM327 text. */
public class SimLink implements Link {
    public final Map<String, Map<String, String>> ecus = new HashMap<>();
    private String header = "7DF";
    private final StringBuilder pending = new StringBuilder();
    public int calls = 0;
    public int dropAfter = -1;          // simulate a lost connection after this many requests
    public int addCodeAfter = -1;       // P0A7A appears on the engine / powertrain unit after this many requests
    public boolean reportVin = true;
    public boolean silent = false;      // an adapter that never answers
    public volatile boolean carOff = false;   // the car stops answering; the adapter still does
    public final java.util.List<String> sent = new java.util.ArrayList<>();
    /** Every command in order, including the AT ones. */
    public final java.util.List<String> allCmds = new java.util.ArrayList<>();

    public SimLink() {
        for (String[] r : SimData.REPLIES) {
            Map<String, String> t = ecus.get(r[0]);
            if (t == null) ecus.put(r[0], t = new HashMap<>());
            if (!r[1].isEmpty()) t.put(r[1], r[2]);
        }
    }

    @Override
    public synchronized void send(byte[] data) throws IOException {
        String c = new String(data, StandardCharsets.US_ASCII).trim().toUpperCase();
        calls++;
        if (dropAfter > 0 && calls > dropAfter) throw new IOException("Bluetooth connection lost (simulated)");
        if (addCodeAfter > 0 && calls == addCodeAfter)
            ecus.get("7E0").put("03", "43010A7A");
        if (silent) return;
        pending.append("\r").append(respond(c)).append("\r\r>");
    }

    private String respond(String c) {
        allCmds.add(c);
        if (c.startsWith("AT")) {
            if (c.startsWith("ATSH")) header = c.substring(4);
            switch (c) {
                case "ATZ": return "ELM327 v1.5";
                case "ATI": return "ELM327 v1.5";
                case "ATRV": return "12.6V";
                case "ATDP": return "ISO 15765-4 (CAN 11/500)";
                case "ATDPN": return "A6";
                default: return "OK";
            }
        }
        sent.add(header + " " + c);
        if (carOff) return "NO DATA";
        Map<String, String> table = ecus.get(header.equals("7DF") ? "7E0" : header);
        if (table == null) return "NO DATA";
        String hex = table.get(c);
        if (c.equals("0902") && !reportVin) hex = null;
        if (hex == null) hex = "7F" + c.substring(0, 2) + "12";
        return hook(header, c, format(hex));
    }

    /** Answers '?' (unknown command), like an adapter that lacks that command. */
    protected synchronized void sentAt(String c) {
        pending.append("\r?\r\r>");
    }

    /** Tests override this to change a reply (for example to NO DATA). */
    String hook(String header, String c, String reply) {
        return reply;
    }

    /** Formats a reply like a real ELM327 with spaces off, including multi-frame padding. */
    static String format(String hex) {
        int len = hex.length() / 2;
        if (len <= 7) return hex;
        StringBuilder sb = new StringBuilder(String.format("%03X", len)).append("\r0:").append(hex, 0, 12);
        String rest = hex.substring(12);
        int n = 1;
        while (!rest.isEmpty()) {
            String chunk = rest.length() > 14 ? rest.substring(0, 14) : rest;
            while (chunk.length() < 14) chunk += "A";
            sb.append("\r").append(String.format("%X", n % 16)).append(":").append(chunk);
            rest = rest.length() > 14 ? rest.substring(14) : "";
            n++;
        }
        return sb.toString();
    }

    @Override
    public synchronized int poll(byte[] buf) {
        if (pending.length() == 0) return 0;
        int n = Math.min(buf.length, pending.length());
        for (int i = 0; i < n; i++) buf[i] = (byte) pending.charAt(i);
        pending.delete(0, n);
        return n;
    }

    @Override
    public void close() {
    }

    @Override
    public String describe() {
        return "simulated KW906";
    }
}
