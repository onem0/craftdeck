package dev.craftdeck.sdk.settings;

import java.util.List;
import java.util.Map;

/**
 * One setting. key: dotted path, e.g. "lanes.count". label/description: per language ("en" is required,
 * other languages optional). options: allowed values for ENUM. itemType: element type of LIST (STRING, INT, ...).
 */
public record Field(String key, FieldType type, Map<String, String> label, Map<String, String> description,
                    Object defaultValue, Double min, Double max, List<String> options, FieldType itemType, String pattern) {
}
