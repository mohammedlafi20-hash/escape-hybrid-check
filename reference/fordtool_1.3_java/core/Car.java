package com.fordtool.escape.core;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The connected car: VIN, model profile, folder for its files and its control units. */
public class Car {
    public static final String ESCAPE_HYBRID = "escape_hybrid", FORD = "ford", OTHER = "other";

    public static final Map<String, String> KNOWN_ECUS = new LinkedHashMap<>();

    static {
        KNOWN_ECUS.put("7E0", "Engine / powertrain control (PCM)");
        KNOWN_ECUS.put("7E1", "Transaxle control (TCM, with the inverter)");
        KNOWN_ECUS.put("745", "Hybrid battery control (TBCM)");
        KNOWN_ECUS.put("760", "ABS / brakes (usual Ford address; often on another bus)");
    }

    public static String ecuName(String addr) {
        String n = KNOWN_ECUS.get(addr);
        return n != null ? n : "Control unit " + addr;
    }

    public static final class Ecu {
        public final String addr, name;
        public final List<String> mode21 = new ArrayList<>();

        public Ecu(String addr, String name) {
            this.addr = addr;
            this.name = name;
        }
    }

    public final Elm327 elm;
    public String vin, vinSource, make, profile, profileNote = "";
    public Integer year;
    public Boolean checkOk;
    public final File folder;

    public Car(Elm327 elm, File root, String vinOverride, String profileOverride) throws IOException {
        this.elm = elm;
        vin = Obd.readVin(elm);
        vinSource = "read from the car";
        if (vin == null && vinOverride != null && Obd.validVinText(vinOverride.trim().toUpperCase(java.util.Locale.ROOT))) {
            vin = vinOverride.trim().toUpperCase(java.util.Locale.ROOT);   // only a well-formed VIN names the folder
            vinSource = "typed by you";
        }
        if (vin == null) vinSource = "not available";
        if (vin != null) {
            make = Obd.vinMake(vin);
            year = Obd.vinModelYear(vin);
            checkOk = Obd.vinCheckDigitOk(vin);
        }
        if (profileOverride != null && !profileOverride.isEmpty()) {
            profile = profileOverride;
            profileNote = "chosen by you";
        } else profile = detectProfile();
        folder = new File(root, vin != null ? vin : "unknown_vehicle");
        folder.mkdirs();
    }

    /** True if the traction battery control module answers the Escape Hybrid state-of-charge request. */
    private boolean escapeBatteryData() throws IOException {
        if (!elm.can11) return false;
        elm.setEcu(EscHybrid.BATTERY_ECU);
        byte[] r = elm.query("224923", 4000);
        return Elm327.startsWith(r, 0x62, 0x49, 0x23) && r.length >= 5;
    }

    private String detectProfile() throws IOException {
        boolean fordFamily = "Ford".equals(make) || "Mercury".equals(make);
        if (vin != null) {
            profileNote = "from the VIN";
            // 8th VIN character H = the 2.3 L hybrid engine on the 2005-2008 Escape / Mariner Hybrid
            if (fordFamily && vin.charAt(7) == 'H' && (year == null || (year >= 2005 && year <= 2008))) return ESCAPE_HYBRID;
            // A Ford VIN of the right years that is not marked hybrid may still be one: ask the battery computer.
            // Later or earlier years are not probed, so a newer Escape is never decoded with these formulas.
            if ((fordFamily || make == null) && (year == null || (year >= 2005 && year <= 2008)) && escapeBatteryData()) {
                profileNote = (make == null ? "VIN not recognised, but" : "Ford VIN, and") + " the hybrid battery computer answers like an Escape Hybrid";
                return ESCAPE_HYBRID;
            }
            return fordFamily ? FORD : OTHER;
        }
        if (elm.can11) {                    // the transaxle computer gives the hybrid values too, also when the battery computer is out of reach
            elm.setEcu(EscHybrid.TRANSAXLE_ECU);
            byte[] r = elm.query("224983", 4000);
            if (Elm327.startsWith(r, 0x62, 0x49, 0x83) && r.length >= 4) {
                profileNote = "no VIN, but the transaxle computer answers like an Escape Hybrid";
                return ESCAPE_HYBRID;
            }
        }
        // No VIN (common on imports): look for the Escape Hybrid battery data.
        if (escapeBatteryData()) {
            profileNote = "no VIN, but the hybrid battery computer answers like an Escape Hybrid";
            return ESCAPE_HYBRID;
        }
        profileNote = "no VIN available";
        return FORD;
    }

    public boolean isEscapeHybrid() {
        return ESCAPE_HYBRID.equals(profile);
    }

    public String profileTitle() {
        switch (profile) {
            case ESCAPE_HYBRID: return "Ford Escape Hybrid (2005-2008)";
            case FORD: return "Ford / Mercury (general)";
            default: return "Not a Ford or Mercury";
        }
    }

    public String title() {
        String car = vin != null ? (year != null ? year : "unknown year") + " "
                + (make != null ? make : "unknown make") + ", VIN " + vin : "VIN not available";
        return car + "  |  profile: " + profileTitle() + " (" + profileNote + ")";
    }

    // ---- saved list of control units (so later runs need not search again) ----

    public File ecuFile() {
        return new File(folder, "control_units.txt");
    }

    public Map<String, Ecu> loadEcus() {
        File f = ecuFile();
        if (!f.exists()) return null;
        Map<String, Ecu> m = new LinkedHashMap<>();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                String[] p = line.split("\\|", -1);
                if (p.length < 3 || !Elm327.validAddress(p[0])) continue;     // skip damaged lines
                Ecu e = new Ecu(p[0], p[1]);
                for (String req : p[2].split(","))
                    if (req.matches("21[0-9A-F]{2}")) e.mode21.add(req);
                m.put(e.addr, e);
            }
        } catch (IOException e) {
            return null;
        }
        return m.isEmpty() ? null : m;
    }

    public void saveEcus(Map<String, Ecu> ecus) throws IOException {
        try (Writer w = new OutputStreamWriter(new FileOutputStream(ecuFile()), StandardCharsets.UTF_8)) {
            for (Ecu e : ecus.values()) w.write(e.addr + "|" + e.name + "|" + String.join(",", e.mode21) + "\n");
        }
    }

    // ---- finding control units ----

    public static boolean ping(Elm327 elm, String addr) throws IOException {
        elm.setEcu(addr);
        for (String req : new String[]{"0100", "224923", "1A80"}) if (elm.query(req, 3000).length > 0) return true;
        return false;
    }

    public Map<String, Ecu> quickEcus() throws IOException {
        Map<String, Ecu> found = new LinkedHashMap<>();
        if (!elm.can11) {
            found.put("default", new Ecu("default", "All control units (non-CAN car)"));
            return found;
        }
        for (String addr : KNOWN_ECUS.keySet()) if (ping(elm, addr)) found.put(addr, new Ecu(addr, ecuName(addr)));
        return found;
    }

    /** The saved list from Discover, or a quick check of the usual Ford addresses. */
    public Map<String, Ecu> ecus(String[] how) throws IOException {
        Map<String, Ecu> saved = loadEcus();
        if (saved != null) {
            how[0] = "saved list from Discover";
            return saved;
        }
        how[0] = "quick check of the usual Ford addresses (use Discover for all)";
        return quickEcus();
    }
}
