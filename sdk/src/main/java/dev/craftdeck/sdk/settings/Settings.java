package dev.craftdeck.sdk.settings;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Resolved values of a plugin's settings (schema defaults, then network, group, task and service values). */
public final class Settings {
    private static final Pattern DUR = Pattern.compile("(\\d+)\\s*([smhd])");
    private final Map<String, Object> values;

    public Settings(Map<String, Object> values) {
        this.values = Collections.unmodifiableMap(values);
    }

    public Map<String, Object> asMap() {
        return values;
    }

    public Object get(String key) {
        return values.get(key);
    }

    public boolean has(String key) {
        return values.containsKey(key);
    }

    public boolean getBool(String key, boolean def) {
        Object v = values.get(key);
        return v instanceof Boolean b ? b : v == null ? def : Boolean.parseBoolean(String.valueOf(v));
    }

    public long getLong(String key, long def) {
        Object v = values.get(key);
        if (v instanceof Number n) return n.longValue();
        try {
            return v == null ? def : Long.parseLong(String.valueOf(v).trim());
        } catch (NumberFormatException e) {
            return def;
        }
    }

    public int getInt(String key, int def) {
        return (int) getLong(key, def);
    }

    public double getDouble(String key, double def) {
        Object v = values.get(key);
        if (v instanceof Number n) return n.doubleValue();
        try {
            return v == null ? def : Double.parseDouble(String.valueOf(v).trim());
        } catch (NumberFormatException e) {
            return def;
        }
    }

    public String getString(String key, String def) {
        Object v = values.get(key);
        return v == null ? def : String.valueOf(v);
    }

    @SuppressWarnings("unchecked")
    public List<Object> getList(String key) {
        Object v = values.get(key);
        return v instanceof List<?> l ? (List<Object>) l : List.of();
    }

    public List<String> getStringList(String key) {
        return getList(key).stream().map(String::valueOf).toList();
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> getMap(String key) {
        Object v = values.get(key);
        return v instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    /** "90s", "5m", "2h", "1d", "1h30m" or a number of seconds. */
    public Duration getDuration(String key, Duration def) {
        Object v = values.get(key);
        if (v == null) return def;
        if (v instanceof Number n) return Duration.ofSeconds(n.longValue());
        Matcher m = DUR.matcher(String.valueOf(v).toLowerCase(java.util.Locale.ROOT));
        long s = 0;
        boolean any = false;
        while (m.find()) {
            any = true;
            long n = Long.parseLong(m.group(1));
            s += switch (m.group(2)) {
                case "s" -> n;
                case "m" -> n * 60;
                case "h" -> n * 3600;
                default -> n * 86400;
            };
        }
        return any ? Duration.ofSeconds(s) : def;
    }

    public LocalDateTime getDateTime(String key, LocalDateTime def) {
        Object v = values.get(key);
        try {
            return v == null ? def : LocalDateTime.parse(String.valueOf(v));
        } catch (RuntimeException e) {
            return def;
        }
    }

    /** Colour "#rrggbb" as 0xRRGGBB. */
    public int getColor(String key, int def) {
        Object v = values.get(key);
        try {
            String s = String.valueOf(v);
            return v == null ? def : Integer.parseInt(s.startsWith("#") ? s.substring(1) : s, 16) & 0xFFFFFF;
        } catch (RuntimeException e) {
            return def;
        }
    }

    /** Position (x, y, z, yaw, pitch, world). */
    public Position getPosition(String key, Position def) {
        Map<String, Object> m = getMap(key);
        if (m.isEmpty()) return def;
        return new Position(m.get("world") == null ? "" : String.valueOf(m.get("world")), num(m, "x"), num(m, "y"), num(m, "z"),
                (float) num(m, "yaw"), (float) num(m, "pitch"));
    }

    private static double num(Map<String, Object> m, String k) {
        Object o = m.get(k);
        return o instanceof Number n ? n.doubleValue() : 0;
    }

    public record Position(String world, double x, double y, double z, float yaw, float pitch) {
    }
}
