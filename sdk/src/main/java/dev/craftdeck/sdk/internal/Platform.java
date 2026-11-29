package dev.craftdeck.sdk.internal;

import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.logging.Logger;

/** What a bridge plugin provides to the SDK runtime. Internal API. */
public interface Platform {

    /** "paper" or "velocity". */
    String platform();

    /** Runs a task on the main thread (Paper) or a worker thread (Velocity). */
    void runMain(Runnable task);

    /**
     * Sends a player to a target if this server can do it itself (Velocity: the player is on this proxy; Paper: player is online here,
     * via the proxy channel). Returns null if not possible locally (the node forwards it to the proxy then).
     */
    CompletableFuture<Boolean> sendPlayerLocal(UUID player, String target);

    /** Live values of this server for the node (players, tps, mspt, ...). */
    Map<String, Object> serverStatus();

    /** Called when the node pushes something only the platform can do (e.g. "send" on the proxy). */
    void onPlatformEvent(String type, Map<String, Object> data);

    Logger logger();

    /** Folder for the cache file. */
    Path dataDir();
}
