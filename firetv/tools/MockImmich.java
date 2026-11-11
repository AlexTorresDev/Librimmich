// A tiny fake Immich server for trying the Fire TV app without a real library:
//   java tools\MockImmich.java            (listens on :2283)
//   adb reverse tcp:2283 tcp:2283         (so the TV reaches it as http://127.0.0.1:2283)
//   adb shell am start -n com.enthu.librimmich/.MainActivity --es server http://127.0.0.1:2283 --es key test
// It serves 120 generated pictures (every 5th is marked as a video) and answers the few calls the library page makes.
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MockImmich {
    static final int N = 120;

    static String asset(int i) {
        boolean video = i % 5 == 0;
        int w = i % 3 == 0 ? 1080 : 1920, h = i % 3 == 0 ? 1920 : 1080;
        LocalDateTime d = LocalDateTime.of(2024, 1 + (i / 12) % 12, 1 + i % 27, 12, 0);
        return "{\"id\":\"a" + i + "\",\"type\":\"" + (video ? "VIDEO" : "IMAGE") + "\",\"originalFileName\":\"IMG_" + i + (video ? ".mp4" : ".jpg") + "\","
                + "\"fileCreatedAt\":\"" + d + ":00.000Z\",\"localDateTime\":\"" + d + ":00.000Z\",\"isFavorite\":" + (i % 7 == 0) + ","
                + "\"duration\":\"" + (video ? "0:00:08.000000" : "0:00:00.00000") + "\",\"livePhotoVideoId\":null,"
                + "\"exifInfo\":{\"exifImageWidth\":" + w + ",\"exifImageHeight\":" + h + ",\"orientation\":\"1\",\"city\":\"Testville\",\"country\":\"Mockland\",\"fileSizeInByte\":" + (1000000 + i * 1234) + "}}";
    }

    static byte[] jpeg(int i, int size) throws Exception {
        boolean tall = i % 3 == 0;
        int w = size, h = size * 9 / 16;
        if (tall) { int t = w; w = h; h = t; }
        BufferedImage im = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = im.createGraphics();
        g.setPaint(new GradientPaint(0, 0, Color.getHSBColor((i * 37 % 360) / 360f, .6f, .9f), w, h, Color.getHSBColor(((i * 37 + 60) % 360) / 360f, .7f, .35f)));
        g.fillRect(0, 0, w, h);
        g.setColor(Color.WHITE);
        g.setFont(new Font("SansSerif", Font.BOLD, Math.max(16, h / 5)));
        g.drawString("#" + i + (i % 5 == 0 ? " ▶" : ""), w / 12, h / 2);
        g.dispose();
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        ImageIO.write(im, "jpg", o);
        return o.toByteArray();
    }

    static void send(HttpExchange x, int code, String type, byte[] b) throws Exception {
        x.getResponseHeaders().add("Content-Type", type);
        x.sendResponseHeaders(code, b.length);
        try (OutputStream o = x.getResponseBody()) { o.write(b); }
    }

    public static void main(String[] a) throws Exception {
        HttpServer s = HttpServer.create(new InetSocketAddress(2283), 0);
        s.createContext("/", x -> {
            try {
                String path = x.getRequestURI().getPath(), q = x.getRequestURI().getQuery() == null ? "" : x.getRequestURI().getQuery();
                String body = new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                System.out.println(x.getRequestMethod() + " " + path + (q.isEmpty() ? "" : "?" + q) + (body.isEmpty() ? "" : " " + body));
                String json = null;
                if (path.equals("/api/users/me")) json = "{\"id\":\"u1\",\"name\":\"Mock\"}";
                else if (path.equals("/api/timeline/buckets")) {
                    StringBuilder sb = new StringBuilder("[");
                    for (int m = 11; m >= 0; m--) sb.append(m < 11 ? "," : "").append("{\"timeBucket\":\"2024-").append(String.format("%02d", m + 1)).append("-01T00:00:00.000Z\",\"count\":10}");
                    json = sb.append("]").toString();
                } else if (path.startsWith("/api/search/") && !path.equals("/api/search/cities")) {
                    Matcher pm = Pattern.compile("\"page\":(\\d+)").matcher(body), sm = Pattern.compile("\"size\":(\\d+)").matcher(body);
                    int page = pm.find() ? Integer.parseInt(pm.group(1)) : 1, size = sm.find() ? Integer.parseInt(sm.group(1)) : 200;
                    StringBuilder sb = new StringBuilder("{\"assets\":{\"items\":[");
                    int from = (page - 1) * size, to = Math.min(N, from + size);
                    for (int i = from; i < to; i++) sb.append(i > from ? "," : "").append(asset(i));
                    sb.append("],\"total\":").append(to - from).append(",\"count\":").append(to - from).append(",\"nextPage\":").append(to < N ? "\"" + (page + 1) + "\"" : "null").append("}}");
                    json = sb.toString();
                } else if (path.equals("/api/albums") || path.equals("/api/memories") || path.equals("/api/map/markers")) json = "[]";
                else if (path.equals("/api/people")) json = "{\"people\":[],\"hasNextPage\":false,\"total\":0}";
                else if (path.equals("/api/server/config")) json = "{}";
                else if (path.equals("/api/auth/login")) json = "{\"accessToken\":\"mock\"}";
                else if (path.equals("/api/search/cities")) { StringBuilder sb = new StringBuilder("["); for (int i = 1; i <= 6; i++) sb.append(i > 1 ? "," : "").append(asset(i * 7).replace("Testville", "City" + i)); json = sb.append("]").toString(); }
                else if (path.matches("/api/assets/a\\d+")) json = asset(Integer.parseInt(path.substring("/api/assets/a".length())));
                if (json != null) { send(x, 200, "application/json", json.getBytes(StandardCharsets.UTF_8)); return; }
                Matcher m = Pattern.compile("/api/assets/a(\\d+)/thumbnail").matcher(path);
                if (m.matches()) { send(x, 200, "image/jpeg", jpeg(Integer.parseInt(m.group(1)), q.contains("preview") ? 1440 : 250)); return; }
                send(x, 404, "application/json", "{\"message\":\"not mocked\"}".getBytes());
            } catch (Exception e) { e.printStackTrace(); try { send(x, 500, "text/plain", String.valueOf(e).getBytes()); } catch (Exception ignored) { } }
        });
        s.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(8));
        s.start();
        System.out.println("Mock Immich on :2283");
    }
}
