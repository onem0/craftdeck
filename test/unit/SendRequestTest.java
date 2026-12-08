// Unit test: the answers of the proxy bridge to "player.send" – only an arrived player is ok:
//   ./build.sh bridge-velocity
//   java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/SendRequestTest.java
import com.velocitypowered.api.proxy.ConnectionRequestBuilder.Status;
import dev.craftdeck.bridge.velocity.SendRequest;
import java.util.Map;

public class SendRequestTest {
    static int bad = 0;

    static void check(String name, boolean ok, Object got) {
        if (!ok) bad++;
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : " -> " + got));
    }

    public static void main(String[] args) {
        check("op name the panel uses", SendRequest.OP.equals("player.send"), SendRequest.OP);
        for (Status s : Status.values()) {
            Map<String, Object> a = SendRequest.outcome(s, "Alex", "smp-1", "Server closed");
            boolean want = s == Status.SUCCESS || s == Status.ALREADY_CONNECTED;
            check(s + " -> ok " + want, Boolean.valueOf(want).equals(a.get("ok")), a);
            check(s + ": message and data", a.get("message") instanceof String m && !m.isBlank() && a.get("data") instanceof Map, a);
        }
        check("SUCCESS names the server", String.valueOf(SendRequest.outcome(Status.SUCCESS, "Alex", "smp-1", null).get("message")).contains("smp-1"), null);
        check("SERVER_DISCONNECTED carries the reason", String.valueOf(SendRequest.outcome(Status.SERVER_DISCONNECTED, "Alex", "smp-1", "You are not whitelisted").get("message")).contains("not whitelisted"), null);
        check("no answer within the panel's 15 s", SendRequest.TIMEOUT_SECONDS < 15, SendRequest.TIMEOUT_SECONDS);
        // review: what the player sees – the reason of a server that refused them, nothing misleading
        check("refused with a reason: messages.refused", "messages.refused".equals(SendRequest.notice(Status.SERVER_DISCONNECTED, true)), SendRequest.notice(Status.SERVER_DISCONNECTED, true));
        check("refused without a reason: messages.unreachable", "messages.unreachable".equals(SendRequest.notice(Status.SERVER_DISCONNECTED, false)), null);
        check("connection in progress: no 'unreachable'", SendRequest.notice(Status.CONNECTION_IN_PROGRESS, false) == null, SendRequest.notice(Status.CONNECTION_IN_PROGRESS, false));
        check("cancelled (a guard tells the player itself): no second message", SendRequest.notice(Status.CONNECTION_CANCELLED, true) == null, null);
        check("success: no message", SendRequest.notice(Status.SUCCESS, false) == null && SendRequest.notice(Status.ALREADY_CONNECTED, false) == null, null);
        System.out.println(bad == 0 ? "\nall passed" : "\n" + bad + " failed");
        System.exit(bad == 0 ? 0 : 1);
    }
}
