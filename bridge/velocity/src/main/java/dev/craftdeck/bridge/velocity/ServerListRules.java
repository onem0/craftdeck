package dev.craftdeck.bridge.velocity;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Conditions of the server list entries (texts in motd.variants, icons in motd.icons): which entries may be shown
 * now, and which of them take turns (the highest priority). No Velocity types, so it can be tested on its own. The
 * panel's preview does the same in TypeScript (panel/app/utils/serverList.ts); test/fixtures/server-list-cases.json
 * keeps both in step.
 */
public final class ServerListRules {
    public static final List<String> DAYS = List.of("mon", "tue", "wed", "thu", "fri", "sat", "sun");
    private static final Pattern TIME = Pattern.compile("^(\\d{1,2}):(\\d{2})\\s*-\\s*(\\d{1,2}):(\\d{2})$");
    private static final Pattern DATE = Pattern.compile("^(?:(\\d{4})-)?(\\d{1,2})-(\\d{1,2})(?:[ T](\\d{1,2}):(\\d{2}))?$");
    private static final Pattern COND = Pattern.compile("^(!?)\\s*([a-z0-9_]{1,48})\\s*(?:(==|=|!=|>=|<=|>|<)\\s*(.*))?$");
    private static final Pattern NUMBER = Pattern.compile("^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$");

    private ServerListRules() {
    }

    /**
     * What a ping is checked against.
     *
     * @param now         local time in the time zone of the server list
     * @param online      players online
     * @param host        address the client pinged ("" = unknown)
     * @param version     client version like 1.21.4 ("" = unknown)
     * @param placeholder value of a placeholder ("" when unknown)
     */
    public record Ctx(LocalDateTime now, int online, String host, String version, Function<String, String> placeholder) {
    }

    /** Indexes of the entries that take turns now: their conditions hold, highest priority among them. */
    public static List<Integer> candidates(List<Map<String, Object>> entries, Ctx c) {
        List<Integer> ok = new ArrayList<>();
        int top = Integer.MIN_VALUE;
        for (int i = 0; i < entries.size(); i++) {
            if (!failing(entries.get(i), c).isEmpty()) continue;
            ok.add(i);
            top = Math.max(top, priority(entries.get(i)));
        }
        List<Integer> out = new ArrayList<>();
        for (int i : ok) if (priority(entries.get(i)) == top) out.add(i);
        return out;
    }

    public static int priority(Map<String, Object> e) {
        Double p = number(e.get("priority"));
        return p == null ? 0 : (int) (double) p;
    }

    /** The conditions that do not hold (empty = the entry may be shown); wrongly written conditions never hold. */
    public static List<String> failing(Map<String, Object> e, Ctx c) {
        List<String> out = new ArrayList<>();
        if (Boolean.FALSE.equals(e.get("enabled"))) out.add("enabled");
        List<String> days = list(e.get("days")).stream().map(d -> d.toLowerCase(Locale.ROOT)).toList();
        if (!days.isEmpty() && !days.contains(DAYS.get(c.now().getDayOfWeek().getValue() - 1))) out.add("days");
        if (has(e.get("time"))) {
            int[] t = parseTime(String.valueOf(e.get("time")));
            int n = c.now().getHour() * 60 + c.now().getMinute();
            if (t == null || (t[0] != t[1] && (t[0] < t[1] ? n < t[0] || n >= t[1] : n < t[0] && n >= t[1]))) out.add("time");
        }
        long[] from = has(e.get("from")) ? parseDate(String.valueOf(e.get("from")), false) : null;
        long[] until = has(e.get("until")) ? parseDate(String.valueOf(e.get("until")), true) : null;
        if (has(e.get("from")) && from == null) out.add("from");
        if (has(e.get("until")) && until == null) out.add("until");
        if (from != null && until != null && from[0] == 1 && until[0] == 1 && from[1] > until[1]) {
            // every year across new year (12-28 … 01-02)
            long n = nowKey(c.now(), true);
            if (n < from[1] && n > until[1]) {
                out.add("from");
                out.add("until");
            }
        } else {
            if (from != null && nowKey(c.now(), from[0] == 1) < from[1]) out.add("from");
            if (until != null && nowKey(c.now(), until[0] == 1) > until[1]) out.add("until");
        }
        if (has(e.get("minOnline"))) {
            Double v = number(e.get("minOnline"));
            if (v == null || !(c.online() >= v)) out.add("minOnline");
        }
        if (has(e.get("maxOnline"))) {
            Double v = number(e.get("maxOnline"));
            if (v == null || !(c.online() <= v)) out.add("maxOnline");
        }
        List<String> hosts = list(e.get("hosts"));
        if (!hosts.isEmpty() && hosts.stream().noneMatch(h -> hostMatches(h, c.host()))) out.add("hosts");
        if (has(e.get("minVersion")) && (c.version().isEmpty() || compareVersions(c.version(), String.valueOf(e.get("minVersion"))) < 0)) out.add("minVersion");
        if (has(e.get("maxVersion")) && (c.version().isEmpty() || compareVersions(c.version(), String.valueOf(e.get("maxVersion"))) > 0)) out.add("maxVersion");
        if (has(e.get("if"))) {
            for (String part : String.valueOf(e.get("if")).split("&&", -1)) {
                if (!Boolean.TRUE.equals(placeholderCondition(part, c.placeholder()))) {
                    out.add("if");
                    break;
                }
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ parts

    /** [from, to] in minutes of the day, or null. */
    static int[] parseTime(String s) {
        Matcher m = TIME.matcher(s.trim());
        if (!m.matches()) return null;
        int a = minutes(m.group(1), m.group(2), false), b = minutes(m.group(3), m.group(4), true);
        return a < 0 || b < 0 ? null : new int[] {a, b};
    }

    private static int minutes(String h, String m, boolean end) {
        int hh = Integer.parseInt(h), mm = Integer.parseInt(m);
        if (mm > 59 || hh > 24 || (hh == 24 && (mm > 0 || !end))) return -1;
        return hh * 60 + mm;
    }

    /** {yearly ? 1 : 0, comparable key}, or null when the text is no date. */
    static long[] parseDate(String s, boolean end) {
        Matcher m = DATE.matcher(s.trim());
        if (!m.matches()) return null;
        int month = Integer.parseInt(m.group(2)), day = Integer.parseInt(m.group(3));
        boolean timed = m.group(4) != null;
        int hour = timed ? Integer.parseInt(m.group(4)) : end ? 23 : 0, minute = timed ? Integer.parseInt(m.group(5)) : end ? 59 : 0;
        if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
        boolean yearly = m.group(1) == null;
        long key = month * 1_000_000L + day * 10_000L + hour * 100L + minute;
        return new long[] {yearly ? 1 : 0, yearly ? key : Long.parseLong(m.group(1)) * 100_000_000L + key};
    }

    private static long nowKey(LocalDateTime t, boolean yearly) {
        long k = t.getMonthValue() * 1_000_000L + t.getDayOfMonth() * 10_000L + t.getHour() * 100L + t.getMinute();
        return yearly ? k : t.getYear() * 100_000_000L + k;
    }

    /** Compares versions like 1.20.5 and 1.21 part by part (missing parts are 0). */
    public static int compareVersions(String a, String b) {
        String[] pa = a.trim().split("\\."), pb = b.trim().split("\\.");
        for (int i = 0; i < Math.max(pa.length, pb.length); i++) {
            int x = leadingInt(i < pa.length ? pa[i] : "0"), y = leadingInt(i < pb.length ? pb[i] : "0");
            if (x != y) return x < y ? -1 : 1;
        }
        return 0;
    }

    private static int leadingInt(String s) {
        Matcher m = Pattern.compile("^\\s*([+-]?\\d+)").matcher(s);
        if (!m.find()) return 0;
        try {
            return Integer.parseInt(m.group(1));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    /** Host without port, trailing dot and the Forge marker, lower case. */
    public static String normalizeHost(String h) {
        if (h == null) return "";
        int nul = h.indexOf('\0');
        String s = (nul >= 0 ? h.substring(0, nul) : h).trim().toLowerCase(Locale.ROOT).replaceAll(":\\d+$", "");
        return s.endsWith(".") ? s.substring(0, s.length() - 1) : s;
    }

    static boolean hostMatches(String pattern, String host) {
        String p = normalizeHost(pattern);
        if (p.isEmpty()) return false;
        StringBuilder re = new StringBuilder("^");
        String[] parts = p.split("\\*", -1);
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) re.append(".*");
            re.append(Pattern.quote(parts[i]));
        }
        return Pattern.compile(re.append('$').toString()).matcher(normalizeHost(host)).matches();
    }

    private static boolean truthy(String v) {
        String t = v.trim();
        return !t.isEmpty() && !t.equalsIgnoreCase("false") && !t.equals("0");
    }

    /** One placeholder condition; null when it cannot be read. */
    static Boolean placeholderCondition(String cond, Function<String, String> value) {
        Matcher m = COND.matcher(cond.trim());
        if (!m.matches()) return null;
        String raw = value.apply(m.group(2));
        String v = raw == null ? "" : raw;
        boolean r;
        String op = m.group(3);
        if (op == null) r = truthy(v);
        else {
            String want = m.group(4) == null ? "" : m.group(4).trim();
            switch (op) {
                case "=", "==" -> r = v.trim().equalsIgnoreCase(want);
                case "!=" -> r = !v.trim().equalsIgnoreCase(want);
                default -> {
                    Double a = parseNumber(v.trim()), b = parseNumber(want);
                    if (a == null || b == null) r = false;
                    else r = switch (op) {
                        case ">" -> a > b;
                        case "<" -> a < b;
                        case ">=" -> a >= b;
                        default -> a <= b;
                    };
                }
            }
        }
        return m.group(1).isEmpty() == r;
    }

    // ------------------------------------------------------------------ values

    private static boolean has(Object o) {
        return o != null && !(o instanceof String s && s.isEmpty());
    }

    /** A decimal number (no hex, no Infinity, no 5d/5f), or null. */
    private static Double parseNumber(String s) {
        if (!NUMBER.matcher(s).matches()) return null;
        try {
            double d = Double.parseDouble(s);
            return Double.isFinite(d) ? d : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Double number(Object o) {
        if (o instanceof Number n) return Double.isFinite(n.doubleValue()) ? n.doubleValue() : null; // JSON numbers
        if (o instanceof String s) return parseNumber(s.trim());
        return null;
    }

    private static List<String> list(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> l) for (Object x : l) {
            String s = String.valueOf(x).trim();
            if (!s.isEmpty()) out.add(s);
        }
        return out;
    }
}
