// A tiny web server for test/web-test.mjs: plays a plugin's web page (it is a java process, like a Minecraft server).
//   java WebEcho.java <port> [<port> …]     listens on 127.0.0.1
// Answers every request with JSON (method, path, headers, body length); a few paths answer redirects/cookies, and a
// WebSocket handshake is accepted and then echoes the raw bytes back.
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

public class WebEcho {
  public static void main(String[] args) throws Exception {
    for (String p : args) {
      ServerSocket ss = new ServerSocket(Integer.parseInt(p), 50, InetAddress.getByName("127.0.0.1"));
      Thread t = new Thread(() -> {
        while (true) {
          try { Socket s = ss.accept(); new Thread(() -> handle(s)).start(); } catch (Exception e) { return; }
        }
      });
      t.start();
    }
    System.out.println("WebEcho ready");
    Thread.currentThread().join();
  }

  static String readLine(InputStream in) throws IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream();
    int c;
    while ((c = in.read()) != -1) {
      if (c == '\n') break;
      if (c != '\r') b.write(c);
    }
    if (c == -1 && b.size() == 0) return null;
    return b.toString(StandardCharsets.ISO_8859_1);
  }

  static String json(String s) {
    StringBuilder o = new StringBuilder("\"");
    for (char ch : s.toCharArray()) {
      if (ch == '"' || ch == '\\') o.append('\\').append(ch);
      else if (ch < 0x20) o.append(String.format("\\u%04x", (int) ch));
      else o.append(ch);
    }
    return o.append('"').toString();
  }

  static void handle(Socket s) {
    try (s) {
      InputStream in = new BufferedInputStream(s.getInputStream());
      OutputStream out = s.getOutputStream();
      while (true) {
        String line = readLine(in);
        if (line == null || line.isEmpty()) return;
        String[] rl = line.split(" ");
        Map<String, String> h = new LinkedHashMap<>();
        String l;
        while ((l = readLine(in)) != null && !l.isEmpty()) {
          int i = l.indexOf(':');
          String k = l.substring(0, i).trim().toLowerCase();
          String v = l.substring(i + 1).trim();
          h.put(k, h.containsKey(k) ? h.get(k) + ", " + v : v);
        }
        int len = h.containsKey("content-length") ? Integer.parseInt(h.get("content-length")) : 0;
        byte[] body = in.readNBytes(len);
        String path = rl[1];
        if ("websocket".equalsIgnoreCase(h.get("upgrade"))) {
          String acc = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
            .digest((h.get("sec-websocket-key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.ISO_8859_1)));
          out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acc + "\r\nX-Echo-Path: " + path + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
          out.flush();
          byte[] buf = new byte[4096];
          int n;
          while ((n = in.read(buf)) != -1) { out.write(buf, 0, n); out.flush(); }
          return;
        }
        String extra = "";
        int status = 200;
        if (path.startsWith("/redirect-rel")) { status = 302; extra = "Location: /foo?x=1\r\n"; }
        else if (path.startsWith("/redirect-abs")) { status = 302; extra = "Location: http://127.0.0.1:" + s.getLocalPort() + "/bar\r\n"; }
        else if (path.startsWith("/redirect-ext")) { status = 302; extra = "Location: https://example.org/x\r\n"; }
        else if (path.startsWith("/cookies")) {
          extra = "Set-Cookie: a=1; Path=/\r\nSet-Cookie: craftdeck_session=evil; Path=/\r\nSet-Cookie: cdweb_panel=evil; Path=/\r\n"
            + "Set-Cookie: b=2; Domain=127.0.0.1; Path=/x; HttpOnly\r\nSet-Cookie: c=3\r\nClear-Site-Data: \"cookies\"\r\nService-Worker-Allowed: /\r\nX-Frame-Options: DENY\r\n";
        }
        StringBuilder j = new StringBuilder("{\"method\":" + json(rl[0]) + ",\"path\":" + json(path) + ",\"port\":" + s.getLocalPort() + ",\"bodyLength\":" + body.length + ",\"headers\":{");
        boolean first = true;
        for (Map.Entry<String, String> e : h.entrySet()) {
          if (!first) j.append(',');
          first = false;
          j.append(json(e.getKey())).append(':').append(json(e.getValue()));
        }
        j.append("}}");
        byte[] res = j.toString().getBytes(StandardCharsets.UTF_8);
        out.write(("HTTP/1.1 " + status + " X\r\nContent-Type: application/json\r\nContent-Length: " + res.length + "\r\n" + extra + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
        out.write(res);
        out.flush();
      }
    } catch (Exception e) {
      // connection gone
    }
  }
}
