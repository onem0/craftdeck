package dev.craftdeck.bridge.velocity;

import java.util.List;
import net.luckperms.api.model.data.DataMutateResult;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.track.Track;

/**
 * Changes of a LuckPerms track: the order, appending and removing groups – every refusal of LuckPerms is an
 * error, never a success message. A track goes from its lowest group (the first, position 1) to its
 * highest; {@code promote} moves a player to the next group. Works only on the {@link Track} it is given – saving and
 * telling the other servers is the caller's job – and uses no Velocity types, so it is unit tested with a fake track.
 */
public final class TrackOps {
    private TrackOps() {
    }

    /**
     * Puts a group at a position of the track: 1 is the lowest group. A group that is already in the track is moved
     * there (the other groups keep their order), a new one is inserted. Nothing is changed when the position is
     * outside the track.
     */
    public static String insert(Track track, Group group, int position) {
        String name = group.getName();
        List<String> groups = track.getGroups();
        int from = groups.indexOf(name);
        int max = from < 0 ? groups.size() + 1 : groups.size();
        if (position < 1 || position > max)
            throw new IllegalArgumentException("position " + position + " is outside the track " + track.getName() + " (1 to " + max + ")");
        if (from == position - 1) return "group " + name + " is already at position " + position + " of track " + track.getName();
        if (from >= 0) need(track.removeGroup(name), "remove " + name + " from track " + track.getName());
        DataMutateResult r = track.insertGroup(group, position - 1);
        if (!r.wasSuccessful()) {
            if (from >= 0) track.insertGroup(group, from); // put it back where it was
            need(r, "insert " + name + " into track " + track.getName());
        }
        return "group " + name + " is now at position " + position + " of track " + track.getName() + ": " + order(track);
    }

    /** Appends a group as the highest of the track; a group that is already in the track is an error. */
    public static String append(Track track, Group group) {
        DataMutateResult r = track.appendGroup(group);
        if (r == DataMutateResult.FAIL_ALREADY_HAS) throw new IllegalArgumentException("group " + group.getName() + " is already in track " + track.getName() + " (" + order(track) + ")");
        need(r, "append " + group.getName() + " to track " + track.getName());
        return "group " + group.getName() + " appended to track " + track.getName() + ": " + order(track);
    }

    /** Removes a group from the track; a group that is not in the track is an error. */
    public static String remove(Track track, String group) {
        DataMutateResult r = track.removeGroup(group);
        if (r == DataMutateResult.FAIL_LACKS) throw new IllegalArgumentException("group " + group + " is not in track " + track.getName() + " (" + order(track) + ")");
        need(r, "remove " + group + " from track " + track.getName());
        return "group " + group + " removed from track " + track.getName() + ": " + order(track);
    }

    /** The position of a request: a whole number (JSON numbers arrive as doubles), "missing" otherwise. */
    public static int position(Object o) {
        if (o == null || String.valueOf(o).isBlank()) throw new IllegalArgumentException("position missing (1 = the lowest group of the track)");
        double d;
        try {
            d = o instanceof Number n ? n.doubleValue() : Double.parseDouble(String.valueOf(o).trim());
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("position: a whole number, 1 = the lowest group of the track");
        }
        if (d != Math.rint(d) || Math.abs(d) > 100_000) throw new IllegalArgumentException("position: a whole number, 1 = the lowest group of the track");
        return (int) d;
    }

    /** The groups of a track from the lowest to the highest, for messages. */
    public static String order(Track track) {
        return track.getGroups().isEmpty() ? "(empty)" : String.join(" > ", track.getGroups());
    }

    private static void need(DataMutateResult r, String what) {
        if (!r.wasSuccessful()) throw new IllegalStateException("LuckPerms could not " + what + " (" + r.name().toLowerCase() + ")");
    }
}
