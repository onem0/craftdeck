package dev.craftdeck.sdk;

import java.util.UUID;

/** An online player of the network (reported by the proxy bridge). */
public record PlayerInfo(UUID uuid, String name, String service, String proxy, long since) {
}
