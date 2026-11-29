package dev.craftdeck.sdk;

import dev.craftdeck.sdk.settings.Settings;
import dev.craftdeck.sdk.settings.SettingsSchema;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * A plugin's presence in the craftdeck panel: settings (rendered as a form from the schema, editable per network,
 * group, task and service), actions (buttons with parameters) and status (values and tables).
 *
 * <pre>{@code
 * Module m = Craftdeck.get().module("greeter", "Greeter");
 * m.settings(schema, s -> reload(s));          // called now and on every change (main thread)
 * m.action("reset", "Reset counter", params, p -> ActionResult.ok("done"));
 * m.status(() -> Status.of("greeted", count));
 * }</pre>
 */
public interface Module {

    String id();

    /** Declares the settings and receives the current values (immediately and after every change). */
    Module settings(SettingsSchema schema, Consumer<Settings> onChange);

    /** Current values (defaults merged with network, group, task and service values). */
    Settings settings();

    /** Only the values set at the node (network, group, task, service), without the schema defaults. */
    java.util.Map<String, Object> overrides();

    /** Changes one value at a scope (for in-game commands); the change comes back through onChange. */
    boolean setSetting(Scope scope, String key, Object value);

    /**
     * An action the panel shows as a button. params: a schema for the parameter form (may be empty).
     * The handler runs on the main thread and returns a result message.
     */
    Module action(String id, String label, SettingsSchema params, Function<Map<String, Object>, ActionResult> handler);

    /** Status shown in the panel; the supplier is polled every few seconds on the main thread. */
    Module status(Supplier<Status> status);

    /** Result of an action. */
    record ActionResult(boolean ok, String message, Map<String, Object> data) {
        public static ActionResult ok(String message) {
            return new ActionResult(true, message, Map.of());
        }

        public static ActionResult fail(String message) {
            return new ActionResult(false, message, Map.of());
        }
    }

    /** Status: named values plus optional tables. */
    record Status(Map<String, Object> values, List<Table> tables) {
        public static Status of(Object... keyValues) {
            Map<String, Object> m = new java.util.LinkedHashMap<>();
            for (int i = 0; i + 1 < keyValues.length; i += 2) m.put(String.valueOf(keyValues[i]), keyValues[i + 1]);
            return new Status(m, List.of());
        }

        public Status table(String title, List<String> columns, List<List<Object>> rows) {
            List<Table> t = new java.util.ArrayList<>(tables);
            t.add(new Table(title, columns, rows));
            return new Status(values, t);
        }
    }

    record Table(String title, List<String> columns, List<List<Object>> rows) {
    }
}
