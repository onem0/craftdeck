package dev.craftdeck.sdk.settings;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Declares the settings of a plugin. The panel renders a form from it (per network, group, task and service),
 * validates the values (type, min/max, options, pattern) and pushes changes to the plugin.
 *
 * <pre>{@code
 * SettingsSchema schema = SettingsSchema.builder()
 *     .section("general", "General")
 *       .bool("enabled", true, "Enabled")
 *       .integer("max-jumps", 0, "Max jumps (0 = endless)").min(0).max(100000)
 *       .enumeration("difficulty", "normal", List.of("easy", "normal", "hard"), "Difficulty")
 *     .section("texts", "Texts")
 *       .minimessage("messages.start", "<green>Go!", "Start message").de("Startnachricht")
 *     .build();
 * }</pre>
 */
public final class SettingsSchema {
    private final List<Section> sections;

    private SettingsSchema(List<Section> sections) {
        this.sections = List.copyOf(sections);
    }

    public List<Section> sections() {
        return sections;
    }

    public static SettingsSchema empty() {
        return new SettingsSchema(List.of());
    }

    /** Default values by key. */
    public Map<String, Object> defaults() {
        Map<String, Object> m = new LinkedHashMap<>();
        for (Section s : sections) for (Field f : s.fields()) if (f.defaultValue() != null) m.put(f.key(), f.defaultValue());
        return m;
    }

    public Field field(String key) {
        for (Section s : sections) for (Field f : s.fields()) if (f.key().equals(key)) return f;
        return null;
    }

    public static Builder builder() {
        return new Builder();
    }

    /**
     * Builds a schema from a tree of default values, e.g. a plugin's default config.yml as nested maps:
     * every top-level key becomes a section, leaves become fields (boolean, whole number, decimal, text, list of
     * texts; maps with x/y/z become positions; texts with MiniMessage tags or below "messages"/"texts" become
     * MiniMessage fields; everything else – lists of objects, maps – becomes a JSON field). Field keys are the dotted
     * paths, so the values can be written straight back into the configuration.
     *
     * @param tree     default values (nested Map/List/String/Number/Boolean)
     * @param jsonKeys paths that should stay one JSON field (e.g. "rewards"), even if they are maps
     */
    public static SettingsSchema fromTree(Map<String, Object> tree, java.util.Set<String> jsonKeys) {
        Builder b = builder();
        for (Map.Entry<String, Object> top : tree.entrySet()) {
            String k = top.getKey();
            Object v = top.getValue();
            if (v instanceof Map<?, ?> m && !jsonKeys.contains(k) && !isPosition(m)) {
                b.section(k, humanize(k));
                addTree(b, k, castMap(m), jsonKeys);
            } else {
                b.section(k, humanize(k));
                addLeaf(b, k, v, jsonKeys);
            }
        }
        return b.build();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Map<?, ?> m) {
        return (Map<String, Object>) m;
    }

    private static boolean isPosition(Map<?, ?> m) {
        return m.containsKey("x") && m.containsKey("y") && m.containsKey("z") && m.size() <= 6;
    }

    private static void addTree(Builder b, String prefix, Map<String, Object> m, java.util.Set<String> jsonKeys) {
        for (Map.Entry<String, Object> e : m.entrySet()) {
            String key = prefix + "." + e.getKey();
            Object v = e.getValue();
            if (v instanceof Map<?, ?> mm && !jsonKeys.contains(key) && !isPosition(mm)) addTree(b, key, castMap(mm), jsonKeys);
            else addLeaf(b, key, v, jsonKeys);
        }
    }

    private static void addLeaf(Builder b, String key, Object v, java.util.Set<String> jsonKeys) {
        String label = humanize(key.substring(key.lastIndexOf('.') + 1));
        if (jsonKeys.contains(key)) b.json(key, v, label);
        else if (v instanceof Boolean x) b.bool(key, x, label);
        else if (v instanceof Integer || v instanceof Long) b.integer(key, ((Number) v).longValue(), label);
        else if (v instanceof Number n) b.decimal(key, n.doubleValue(), label);
        else if (v instanceof Map<?, ?> m && isPosition(m)) b.position(key, castMap(m), label);
        else if (v instanceof List<?> l && l.stream().allMatch(x -> x instanceof String)) b.list(key, FieldType.STRING, l, label);
        else if (v instanceof List<?> l && l.stream().allMatch(x -> x instanceof Number)) b.list(key, FieldType.DOUBLE, l, label);
        else if (v instanceof String s) {
            boolean mini = key.startsWith("messages.") || key.startsWith("texts.") || key.contains(".messages.") || (s.contains("<") && s.contains(">"));
            if (mini) b.minimessage(key, s, label);
            else if (s.matches("#[0-9a-fA-F]{6}")) b.color(key, s, label);
            else if (s.matches("minecraft:[a-z0-9_]+(\\[.*\\])?")) b.block(key, s, label);
            else b.string(key, s, label);
        } else b.json(key, v, label);
    }

    private static String humanize(String k) {
        String s = k.replace('-', ' ').replace('_', ' ');
        return s.isEmpty() ? k : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }

    public static final class Builder {
        private final List<Section> done = new ArrayList<>();
        private String sectionId;
        private Map<String, String> sectionLabel, sectionDesc;
        private List<Field> fields;
        // the field being built
        private String key;
        private FieldType type, itemType;
        private Map<String, String> label, desc;
        private Object def;
        private Double min, max;
        private List<String> options;
        private String pattern;

        private Builder() {
        }

        private void flushField() {
            if (key == null) return;
            if (fields == null) section("general", "General");
            fields.add(new Field(key, type, Map.copyOf(label), Map.copyOf(desc), def, min, max, options == null ? List.of() : List.copyOf(options), itemType, pattern));
            key = null;
        }

        private void flushSection() {
            flushField();
            if (sectionId != null) done.add(new Section(sectionId, Map.copyOf(sectionLabel), Map.copyOf(sectionDesc), List.copyOf(fields)));
            sectionId = null;
        }

        /** Starts a section. */
        public Builder section(String id, String label) {
            flushSection();
            sectionId = id;
            sectionLabel = new LinkedHashMap<>(Map.of("en", label));
            sectionDesc = new LinkedHashMap<>();
            fields = new ArrayList<>();
            return this;
        }

        private Builder field(String k, FieldType t, Object d, String l) {
            flushField();
            if (fields == null) section("general", "General");
            key = k;
            type = t;
            def = d;
            label = new LinkedHashMap<>(Map.of("en", l));
            desc = new LinkedHashMap<>();
            min = max = null;
            options = null;
            itemType = null;
            pattern = null;
            return this;
        }

        public Builder bool(String k, boolean d, String l) { return field(k, FieldType.BOOL, d, l); }
        public Builder integer(String k, long d, String l) { return field(k, FieldType.INT, d, l); }
        public Builder decimal(String k, double d, String l) { return field(k, FieldType.DOUBLE, d, l); }
        public Builder string(String k, String d, String l) { return field(k, FieldType.STRING, d, l); }
        public Builder text(String k, String d, String l) { return field(k, FieldType.TEXT, d, l); }
        public Builder minimessage(String k, String d, String l) { return field(k, FieldType.MINIMESSAGE, d, l); }
        public Builder color(String k, String d, String l) { return field(k, FieldType.COLOR, d, l); }
        public Builder block(String k, String d, String l) { return field(k, FieldType.BLOCK, d, l); }
        public Builder material(String k, String d, String l) { return field(k, FieldType.MATERIAL, d, l); }
        /** Duration like "90s", "5m", "2h", "1d". */
        public Builder duration(String k, String d, String l) { return field(k, FieldType.DURATION, d, l); }
        /** Local date and time "2026-12-01T20:00" (use a TIMEZONE field next to it). */
        public Builder datetime(String k, String d, String l) { return field(k, FieldType.DATETIME, d, l); }
        public Builder timezone(String k, String d, String l) { return field(k, FieldType.TIMEZONE, d, l); }
        /** Position: map with world (optional), x, y, z, yaw, pitch. */
        public Builder position(String k, Map<String, Object> d, String l) { return field(k, FieldType.POSITION, d, l); }

        /** Any JSON value (e.g. a list of objects) – edited as JSON text in the panel. */
        public Builder json(String k, Object d, String l) { return field(k, FieldType.JSON, d, l); }

        public Builder enumeration(String k, String d, List<String> opts, String l) {
            field(k, FieldType.ENUM, d, l);
            options = opts;
            return this;
        }

        public Builder list(String k, FieldType items, List<?> d, String l) {
            field(k, FieldType.LIST, d, l);
            itemType = items;
            return this;
        }

        /** Map of string keys to values of one type. */
        public Builder map(String k, FieldType values, Map<String, ?> d, String l) {
            field(k, FieldType.MAP, d, l);
            itemType = values;
            return this;
        }

        /** Description (English) of the current field, or of the section if no field started yet. */
        public Builder description(String text) {
            if (key != null) desc.put("en", text);
            else sectionDesc.put("en", text);
            return this;
        }

        /** Translation of the current label (field or section) and description, e.g. lang = "de". */
        public Builder label(String lang, String text) {
            if (key != null) label.put(lang, text);
            else sectionLabel.put(lang, text);
            return this;
        }

        public Builder description(String lang, String text) {
            if (key != null) desc.put(lang, text);
            else sectionDesc.put(lang, text);
            return this;
        }

        public Builder min(double v) { min = v; return this; }
        public Builder max(double v) { max = v; return this; }
        public Builder pattern(String regex) { pattern = regex; return this; }

        public SettingsSchema build() {
            flushSection();
            return new SettingsSchema(done);
        }
    }
}
