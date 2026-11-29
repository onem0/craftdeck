package dev.craftdeck.sdk;

/** A group: a set of tasks with shared settings. fallback = players land here on join and on kicks. */
public record GroupInfo(String name, boolean fallback, int services, int runningServices, int players, boolean maintenance) {

    public boolean online() {
        return runningServices > 0;
    }
}
