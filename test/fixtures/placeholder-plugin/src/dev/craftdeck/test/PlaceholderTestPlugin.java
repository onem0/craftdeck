package dev.craftdeck.test;

import dev.craftdeck.sdk.Craftdeck;
import org.bukkit.plugin.java.JavaPlugin;

/** Test fixture: provides {test_hello} and {test_seconds} through the craftdeck SDK placeholder API. */
public final class PlaceholderTestPlugin extends JavaPlugin {
    @Override
    public void onEnable() {
        Craftdeck.get().placeholder("test_hello", () -> "world");
        Craftdeck.get().placeholder("test_seconds", () -> Long.toString(System.currentTimeMillis() / 1000));
    }
}
