package dev.craftdeck.sdk;

import java.util.Map;

/**
 * An event of the network, e.g. {@code service.started}, {@code service.stopped}, {@code service.crashed},
 * {@code player.join}, {@code player.switch}, {@code player.quit}, {@code kv.changed}, or a channel message.
 * data holds JSON-like values (String, Number, Boolean, List, Map).
 */
public record NetworkEvent(String type, long time, Map<String, Object> data) {

    public String string(String key) {
        Object v = data.get(key);
        return v == null ? null : String.valueOf(v);
    }
}
