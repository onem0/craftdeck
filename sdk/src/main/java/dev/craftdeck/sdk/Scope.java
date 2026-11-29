package dev.craftdeck.sdk;

/** Where a value (key-value store, settings) applies. Settings are merged network &lt; group &lt; task &lt; service. */
public enum Scope {
    NETWORK, GROUP, TASK, SERVICE;

    public String id() {
        return name().toLowerCase(java.util.Locale.ROOT);
    }
}
