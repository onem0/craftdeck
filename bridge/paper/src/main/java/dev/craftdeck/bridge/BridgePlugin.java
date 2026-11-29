package dev.craftdeck.bridge;

import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.internal.Platform;
import dev.craftdeck.sdk.internal.SdkRuntime;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.logging.Logger;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * craftdeck bridge for Paper: connects this server to the craftdeck node and provides the craftdeck SDK
 * ({@link Craftdeck#get()}) to other plugins. Players are sent to other services through the proxy bridge
 * (plugin channel {@value #CHANNEL}).
 */
public final class BridgePlugin extends JavaPlugin implements Platform {
    private volatile boolean luckperms;

    static final String CHANNEL = "craftdeck:bridge";
    private SdkRuntime runtime;

    @Override
    public void onLoad() {
        // the SDK has to exist before dependent plugins enable
        try {
            runtime = new SdkRuntime(this);
            runtime.start();
        } catch (IOException e) {
            getLogger().severe("craftdeck SDK could not start: " + e);
        }
    }

    @Override
    public void onEnable() {
        getServer().getMessenger().registerOutgoingPluginChannel(this, CHANNEL);
        luckperms = getServer().getPluginManager().getPlugin("LuckPerms") != null;
        if (luckperms && runtime != null) PaperPermissions.register(runtime);
        ServiceInfo self = Craftdeck.available() ? Craftdeck.get().self() : null;
        getLogger().info("craftdeck bridge ready" + (self == null ? "" : " – service " + self.name() + (self.task().isEmpty() ? "" : ", task " + self.task())));
    }

    @Override
    public void onDisable() {
        if (runtime != null) runtime.stop();
    }

    // ------------------------------------------------------------------ Platform

    @Override
    public String platform() {
        return "paper";
    }

    @Override
    public void runMain(Runnable task) {
        if (!isEnabled()) {
            // during onLoad/disable: run directly
            task.run();
            return;
        }
        if (Bukkit.isPrimaryThread()) task.run();
        else Bukkit.getScheduler().runTask(this, task);
    }

    @Override
    public CompletableFuture<Boolean> sendPlayerLocal(UUID player, String target) {
        Player p = Bukkit.getPlayer(player);
        if (p == null || !p.getListeningPluginChannels().contains(CHANNEL)) return null;
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeUTF("SEND");
            out.writeUTF(target);
            p.sendPluginMessage(this, CHANNEL, bytes.toByteArray());
            return CompletableFuture.completedFuture(true);
        } catch (IOException e) {
            return CompletableFuture.completedFuture(false);
        }
    }

    @Override
    public Map<String, Object> serverStatus() {
        Map<String, Object> m = new LinkedHashMap<>();
        if (luckperms) {
            try {
                m.put("luckperms", PaperPermissions.status());
            } catch (RuntimeException | LinkageError ignored) {
                // LuckPerms not ready
            }
        }
        List<Map<String, Object>> players = new ArrayList<>();
        for (Player p : Bukkit.getOnlinePlayers()) players.add(Map.of("name", p.getName(), "uuid", p.getUniqueId().toString()));
        m.put("players", players);
        m.put("maxPlayers", Bukkit.getMaxPlayers());
        double[] tps = Bukkit.getTPS();
        m.put("tps", List.of(round(tps[0]), round(tps[1]), round(tps[2])));
        m.put("mspt", round(Bukkit.getAverageTickTime()));
        m.put("version", Bukkit.getMinecraftVersion());
        return m;
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }

    @Override
    public void onPlatformEvent(String type, Map<String, Object> data) {
        // nothing platform specific on Paper yet
    }

    @Override
    public Logger logger() {
        return getLogger();
    }

    @Override
    public Path dataDir() {
        return getDataFolder().toPath();
    }

    // ------------------------------------------------------------------ /craftdeck

    @Override
    public boolean onCommand(CommandSender s, Command cmd, String label, String[] args) {
        if (!Craftdeck.available()) {
            s.sendMessage(Component.text("craftdeck SDK not available", NamedTextColor.RED));
            return true;
        }
        Craftdeck c = Craftdeck.get();
        ServiceInfo self = c.self();
        s.sendMessage(Component.text("craftdeck bridge " + getPluginMeta().getVersion() + " – service " + self.name()
                + " (task " + self.task() + ", groups " + self.groups() + "), node " + (c.connected() ? "connected" : "NOT connected (cached data)"), NamedTextColor.GOLD));
        String sub = args.length == 0 ? "" : args[0].toLowerCase(Locale.ROOT);
        if (sub.equals("services") || sub.isEmpty()) {
            for (ServiceInfo si : c.services()) {
                s.sendMessage(Component.text("  " + si.name() + " [" + si.group() + "] " + si.state() + ", " + si.players() + " players", si.running() ? NamedTextColor.GREEN : NamedTextColor.GRAY));
            }
        }
        if (sub.equals("players")) c.players().forEach(p -> s.sendMessage(Component.text("  " + p.name() + " on " + p.service(), NamedTextColor.GRAY)));
        return true;
    }
}
