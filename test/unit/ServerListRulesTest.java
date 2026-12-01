// Unit test of the server list rules of the proxy bridge against the cases the panel's preview is tested with too:
//   ./build.sh bridge-velocity
//   java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/ServerListRulesTest.java
import com.google.gson.Gson;
import dev.craftdeck.bridge.velocity.ServerListRules;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class ServerListRulesTest {
    static int bad = 0;

    static void check(String name, boolean ok, Object got) {
        if (!ok) bad++;
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : " -> " + got));
    }

    @SuppressWarnings("unchecked")
    static ServerListRules.Ctx ctx(Map<String, Object> base, Object over) {
        Map<String, Object> c = new HashMap<>(base);
        if (over instanceof Map<?, ?> o) c.putAll((Map<String, Object>) o);
        Map<String, Object> ph = c.get("placeholders") instanceof Map<?, ?> p ? (Map<String, Object>) p : Map.of();
        return new ServerListRules.Ctx(LocalDateTime.parse((String) c.get("now")), ((Number) c.get("online")).intValue(),
                (String) c.get("host"), (String) c.get("version"), n -> ph.containsKey(n) ? String.valueOf(ph.get(n)) : "");
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        Path file = Path.of(args.length > 0 ? args[0] : "test/fixtures/server-list-cases.json");
        Map<String, Object> fx = new Gson().fromJson(Files.readString(file), Map.class);
        Map<String, Object> base = (Map<String, Object>) fx.get("ctx");
        for (Map<String, Object> k : (List<Map<String, Object>>) fx.get("cases")) {
            List<String> got = ServerListRules.failing((Map<String, Object>) k.get("entry"), ctx(base, k.get("ctx")));
            check("case: " + k.get("name"), got.equals(k.get("failing")), got);
        }
        for (Map<String, Object> k : (List<Map<String, Object>>) fx.get("choices")) {
            List<Integer> got = ServerListRules.candidates((List<Map<String, Object>>) k.get("entries"), ctx(base, k.get("ctx")));
            List<Integer> want = ((List<Number>) k.get("candidates")).stream().map(Number::intValue).toList();
            check("choice: " + k.get("name"), got.equals(want), got);
        }
        check("versions", ServerListRules.compareVersions("1.20.10", "1.20.9") == 1 && ServerListRules.compareVersions("1.21", "1.21.0") == 0
                && ServerListRules.compareVersions("1.8", "26.1") == -1, null);
        check("host normalized", ServerListRules.normalizeHost("Play.Example.NET.:25565").equals("play.example.net"), ServerListRules.normalizeHost("Play.Example.NET.:25565"));
        System.out.println(bad > 0 ? "\n" + bad + " FAILED" : "\nall passed");
        System.exit(bad > 0 ? 1 : 0);
    }
}
