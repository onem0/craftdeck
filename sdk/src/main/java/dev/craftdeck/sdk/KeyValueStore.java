package dev.craftdeck.sdk;

import java.util.Map;
import java.util.Optional;
import java.util.function.BiConsumer;

/**
 * Small key-value store of the network (kept by the node, cached by the bridge – readable while the node is down).
 * Values are JSON-like (String, Number, Boolean, List, Map). Changes are pushed to every service.
 */
public interface KeyValueStore {

    Optional<Object> get(String key);

    Map<String, Object> all();

    /** Sets a value (null removes it). Returns false if the node is not reachable (the value is then only local). */
    boolean set(String key, Object value);

    /** Called on the main thread when a key changes (also for changes made by other services). */
    void watch(String key, BiConsumer<String, Object> listener);
}
