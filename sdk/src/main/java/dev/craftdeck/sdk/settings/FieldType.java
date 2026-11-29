package dev.craftdeck.sdk.settings;

/** Types of setting fields; the panel renders a matching input for each. */
public enum FieldType {
    BOOL, INT, DOUBLE, STRING, TEXT, ENUM, LIST, MAP, COLOR, POSITION, BLOCK, MATERIAL, MINIMESSAGE, DURATION, DATETIME, TIMEZONE,
    /** Any JSON value (objects, lists of objects) – edited as JSON in the panel. */
    JSON;

    public String id() {
        return name().toLowerCase(java.util.Locale.ROOT);
    }
}
