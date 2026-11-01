package qrsort.app;

import java.io.Closeable;
import java.io.IOException;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Function;

/** The print bridge's api, answered inside the app with the printer over Bluetooth. Requests and
 *  replies are the bridge's, except that a WebView never hands the app a request body: the page
 *  stages the label's pixels first, and the print request names them by the token it got back. */
final class Api {
    private static final int HEAD_MM = Raster.HEAD_DOTS / Labels.DOTS_PER_MM;
    private static final int KEEP_STAGED = 8;

    /** One open connection to the printer. */
    interface Printer extends Closeable {
        /** Throws on a printer fault (cover open, no label, ...). */
        BtPrinter.Status status() throws IOException;

        /** {width, length} of the loaded label in mm, 0 where unknown. */
        int[] labelMm() throws IOException;

        void print(Raster.Mono img, int density) throws IOException, InterruptedException;
    }

    /** Opens the printer for one request; it is closed again when the request is answered. */
    interface Connector {
        Printer connect() throws IOException;
    }

    /** HTTP status and JSON body. */
    static final class Reply {
        final int status;
        final String json;

        Reply(int status, String json) {
            this.status = status;
            this.json = json;
        }
    }

    /** The printer over Bluetooth. */
    static final class Bt implements Printer {
        private final BtPrinter p;

        Bt(BtPrinter p) {
            this.p = p;
        }

        @Override
        public BtPrinter.Status status() throws IOException {
            return p.status();
        }

        @Override
        public int[] labelMm() throws IOException {
            return p.labelMm();
        }

        @Override
        public void print(Raster.Mono img, int density) throws IOException, InterruptedException {
            p.printImage(img, density);
        }

        @Override
        public void close() throws IOException {
            p.close();
        }
    }

    private static final class Staged {
        final int[] argb;
        final int width, height;

        Staged(int[] argb, int width, int height) {
            this.argb = argb;
            this.width = width;
            this.height = height;
        }
    }

    private final Connector connector;
    // Its own lock: staging comes from the page's thread, which must not wait for a print.
    private final Map<String, Staged> staged = new LinkedHashMap<>();
    private final Object printer = new Object(); // one connection at a time
    private int next;

    Api(Connector connector) {
        this.connector = connector;
    }

    /** Keeps a label's pixels (ARGB, row-major) for the print request that names the token. */
    String stage(int[] argb, int width, int height) {
        synchronized (staged) {
            Iterator<String> oldest = staged.keySet().iterator();
            while (staged.size() >= KEEP_STAGED) { // ones whose print request never came
                oldest.next();
                oldest.remove();
            }
            String token = Integer.toString(++next);
            staged.put(token, new Staged(argb, width, height));
            return token;
        }
    }

    /** route: the path after "/api/"; query: a parameter by name, null when absent. */
    Reply request(String method, String route, Function<String, String> query) {
        boolean post = "POST".equals(method);
        switch (route) {
            case "printer":
                return post ? notFound() : printer();
            case "print":
                return post ? print(query.apply("density"), query.apply("label")) : notFound();
            case "led": // the LED hangs off the bridge's computer; a phone never has one
                return new Reply(200, post ? "{\"ok\":true,\"attached\":false}"
                        : "{\"ok\":true,\"attached\":false,\"port\":null}");
            default:
                return notFound();
        }
    }

    private Reply printer() {
        synchronized (printer) {
            try (Printer p = connector.connect()) {
                BtPrinter.Status s = p.status();
                int[] mm = labelMm(p);
                return new Reply(200, "{\"ok\":true,\"transport\":\"bluetooth\",\"label_mm\":["
                        + mm[0] + "," + mm[1] + "],\"buf_full\":" + s.bufFull + ",\"busy\":" + s.busy
                        + ",\"printing\":" + s.printing + "}");
            } catch (IOException | RuntimeException e) {
                return error(503, e);
            }
        }
    }

    private Reply print(String density, String token) {
        Staged img;
        synchronized (staged) {
            img = token == null ? null : staged.remove(token);
        }
        if (img == null) {
            return error(400, "no label staged under that token");
        }
        synchronized (printer) {
            try (Printer p = connector.connect()) {
                int[] mm = labelMm(p);
                p.print(Labels.fit(img.argb, img.width, img.height,
                        mm[0] * Labels.DOTS_PER_MM, mm[1] * Labels.DOTS_PER_MM), density(density));
                return new Reply(200, "{\"ok\":true,\"label_mm\":[" + mm[0] + "," + mm[1] + "]}");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return error(503, e);
            } catch (IOException | RuntimeException e) {
                return error(503, e);
            }
        }
    }

    /** The loaded label, 40 x 30 mm where the printer does not say, no wider than the head. */
    private static int[] labelMm(Printer p) throws IOException {
        int[] mm = p.labelMm();
        return new int[] {Math.min(mm[0] > 0 ? mm[0] : 40, HEAD_MM), mm[1] > 0 ? mm[1] : 30};
    }

    /** 0 to 15; 4 when missing or not a number. */
    static int density(String q) {
        try {
            return q == null ? 4 : Math.min(15, Math.max(0, Integer.parseInt(q.trim())));
        } catch (NumberFormatException e) {
            return 4;
        }
    }

    private static Reply notFound() {
        return error(404, "not found");
    }

    private static Reply error(int status, Exception e) {
        return error(status, e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
    }

    private static Reply error(int status, String msg) {
        return new Reply(status, "{\"ok\":false,\"error\":" + quote(msg) + "}");
    }

    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') {
                b.append('\\').append(c);
            } else if (c < 0x20) {
                b.append(String.format("\\u%04x", (int) c));
            } else {
                b.append(c);
            }
        }
        return b.append('"').toString();
    }
}
