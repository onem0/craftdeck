// Unit test: changes of LuckPerms tracks in the proxy bridge (track.insert/append/remove) – with a fake track that behaves
// like LuckPerms' own (insertGroup fails for a group that is already there, removeGroup for one that is not):
//   ./build.sh bridge-velocity
//   java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/maven/api-5.4.jar" test/unit/TrackOpsTest.java
// (on Windows ';' instead of ':')
import dev.craftdeck.bridge.velocity.TrackOps;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import net.luckperms.api.model.data.DataMutateResult;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.track.Track;

public class TrackOpsTest {
    static int bad = 0;

    static void check(String name, boolean ok, Object got) {
        if (!ok) bad++;
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : " -> " + got));
    }

    static Group group(String name) {
        return (Group) Proxy.newProxyInstance(Group.class.getClassLoader(), new Class<?>[]{Group.class}, (p, m, a) -> switch (m.getName()) {
            case "getName" -> name;
            case "toString" -> "group " + name;
            default -> throw new UnsupportedOperationException(m.getName());
        });
    }

    /** A track like LuckPerms' Track model; failInsert makes the next insertGroup fail. */
    static final class Fake {
        final List<String> groups = new ArrayList<>();
        boolean failInsert;
        final Track track = (Track) Proxy.newProxyInstance(Track.class.getClassLoader(), new Class<?>[]{Track.class}, (p, m, a) -> switch (m.getName()) {
            case "getName" -> "staff";
            case "getGroups" -> List.copyOf(groups);
            case "containsGroup" -> groups.contains(a[0] instanceof Group g ? g.getName() : (String) a[0]);
            case "appendGroup" -> { String n = ((Group) a[0]).getName(); if (groups.contains(n)) yield DataMutateResult.FAIL_ALREADY_HAS; groups.add(n); yield DataMutateResult.SUCCESS; }
            case "insertGroup" -> {
                String n = ((Group) a[0]).getName();
                if (failInsert) { failInsert = false; yield DataMutateResult.FAIL; }
                if (groups.contains(n)) yield DataMutateResult.FAIL_ALREADY_HAS;
                groups.add((Integer) a[1], n); // IndexOutOfBoundsException like LuckPerms
                yield DataMutateResult.SUCCESS;
            }
            case "removeGroup" -> { String n = a[0] instanceof Group g ? g.getName() : (String) a[0]; yield groups.remove(n) ? DataMutateResult.SUCCESS : DataMutateResult.FAIL_LACKS; }
            case "toString" -> "track " + groups;
            default -> throw new UnsupportedOperationException(m.getName());
        });

        Fake(String... g) {
            groups.addAll(List.of(g));
        }
    }

    static String error(Runnable r) {
        try {
            r.run();
            return null;
        } catch (RuntimeException e) {
            return e.getMessage();
        }
    }

    public static void main(String[] args) {
        // moving inside the track: position 1 = lowest
        Fake f = new Fake("default", "helper", "mod", "admin");
        String m = TrackOps.insert(f.track, group("admin"), 1);
        check("move the highest to the lowest", f.groups.equals(List.of("admin", "default", "helper", "mod")), f.groups);
        check("message names the new order", m.contains("position 1") && m.contains("admin > default > helper > mod"), m);
        f = new Fake("default", "helper", "mod", "admin");
        TrackOps.insert(f.track, group("default"), 4);
        check("move the lowest to the highest", f.groups.equals(List.of("helper", "mod", "admin", "default")), f.groups);
        f = new Fake("default", "helper", "mod", "admin");
        TrackOps.insert(f.track, group("helper"), 3);
        check("one step higher", f.groups.equals(List.of("default", "mod", "helper", "admin")), f.groups);
        f = new Fake("default", "helper", "mod", "admin");
        TrackOps.insert(f.track, group("mod"), 2);
        check("one step lower", f.groups.equals(List.of("default", "mod", "helper", "admin")), f.groups);
        f = new Fake("default", "helper");
        m = TrackOps.insert(f.track, group("helper"), 2);
        check("same position: nothing changes, no error", f.groups.equals(List.of("default", "helper")) && m.contains("already at position 2"), m);

        // a group that is not in the track yet is inserted
        f = new Fake("default", "admin");
        TrackOps.insert(f.track, group("mod"), 2);
        check("insert a new group in between", f.groups.equals(List.of("default", "mod", "admin")), f.groups);
        f = new Fake("default", "admin");
        TrackOps.insert(f.track, group("owner"), 3);
        check("insert a new group as the highest (size + 1)", f.groups.equals(List.of("default", "admin", "owner")), f.groups);
        f = new Fake();
        TrackOps.insert(f.track, group("default"), 1);
        check("insert into an empty track", f.groups.equals(List.of("default")), f.groups);

        // positions outside the track change nothing
        for (int pos : new int[]{0, -1, 4, 99}) {
            Fake g = new Fake("default", "helper", "mod");
            String e = error(() -> TrackOps.insert(g.track, group("mod"), pos));
            check("move to position " + pos + " of 3 is refused", e != null && e.contains("1 to 3") && g.groups.equals(List.of("default", "helper", "mod")), e + " " + g.groups);
        }
        Fake g5 = new Fake("default", "helper", "mod");
        String e5 = error(() -> TrackOps.insert(g5.track, group("admin"), 5));
        check("insert at position 5 of 3 is refused (1 to 4)", e5 != null && e5.contains("1 to 4") && g5.groups.size() == 3, e5);

        // LuckPerms refuses the insert: the moved group goes back where it was, the error is reported
        Fake g6 = new Fake("default", "helper", "mod");
        g6.failInsert = true;
        String e6 = error(() -> TrackOps.insert(g6.track, group("mod"), 1));
        check("a failed insert is an error and restores the order", e6 != null && e6.contains("could not insert") && g6.groups.equals(List.of("default", "helper", "mod")), e6 + " " + g6.groups);

        // append and remove: a refusal of LuckPerms is an error, never "appended"/"removed" (track.append/remove)
        Fake a = new Fake("default", "mod");
        m = TrackOps.append(a.track, group("admin"));
        check("append a new group as the highest", a.groups.equals(List.of("default", "mod", "admin")) && m.contains("default > mod > admin"), m);
        String ea = error(() -> TrackOps.append(a.track, group("mod")));
        check("append a group that is already in the track is an error", ea != null && ea.contains("already in track staff") && a.groups.equals(List.of("default", "mod", "admin")), ea);
        m = TrackOps.remove(a.track, "mod");
        check("remove a group", a.groups.equals(List.of("default", "admin")) && m.contains("removed") && m.contains("default > admin"), m);
        String er = error(() -> TrackOps.remove(a.track, "mod"));
        check("remove a group that is not in the track is an error", er != null && er.contains("not in track staff"), er);
        String eg = error(() -> TrackOps.remove(a.track, "nope"));
        check("remove an unknown group is an error", eg != null && eg.contains("nope is not in track"), eg);
        Fake full = new Fake("default");
        full.failInsert = true; // unrelated to append: append still works
        check("append is not affected by insert", TrackOps.append(full.track, group("vip")).contains("appended"), full.groups);

        // the position of a request
        check("position from a JSON number (double)", TrackOps.position(2.0) == 2, TrackOps.position(2.0));
        check("position from an integer", TrackOps.position(3) == 3, null);
        check("position from a string", TrackOps.position(" 4 ") == 4, null);
        for (Object o : new Object[]{null, "", "two", 1.5, "1e9"}) {
            String e = error(() -> TrackOps.position(o));
            check("position " + o + " is refused", e != null && e.startsWith("position"), e);
        }
        check("order of an empty track", TrackOps.order(new Fake().track).equals("(empty)"), TrackOps.order(new Fake().track));

        System.out.println(bad == 0 ? "\nall passed" : "\n" + bad + " failed");
        System.exit(bad == 0 ? 0 : 1);
    }
}
