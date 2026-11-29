package dev.craftdeck.sdk.settings;

import java.util.List;
import java.util.Map;

/** A group of fields shown together in the panel. */
public record Section(String id, Map<String, String> label, Map<String, String> description, List<Field> fields) {
}
