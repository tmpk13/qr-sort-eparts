package qrsort.app;

import java.awt.image.BufferedImage;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

import javax.imageio.ImageIO;

/**
 * Runs the app's plain-Java side on the desktop JVM, for the tests:
 *   fit PNG LABEL_W LABEL_H OUT.pbm   a label fitted as the app prints it
 *   size W H BOX_W BOX_H              the size an image shrinks to
 *   api [--label WxH] [--fail MSG] --out DIR REQUEST...
 *       REQUEST is "stage:PNG" or "METHOD:route?query", where "$" in the query is the token of
 *       the last staged label. Prints one line per request and per fake printer event.
 */
public final class AppCheck {
    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "fit": {
                BufferedImage img = ImageIO.read(new File(args[1]));
                writePbm(Labels.fit(argb(img), img.getWidth(), img.getHeight(),
                        Integer.parseInt(args[2]), Integer.parseInt(args[3])), new File(args[4]));
                break;
            }
            case "size": {
                int[] s = Labels.fitSize(Integer.parseInt(args[1]), Integer.parseInt(args[2]),
                        Integer.parseInt(args[3]), Integer.parseInt(args[4]));
                System.out.println(s[0] + " " + s[1]);
                break;
            }
            case "api":
                api(args);
                break;
            default:
                throw new IllegalArgumentException(args[0]);
        }
    }

    private static void api(String[] args) throws IOException {
        Fake fake = new Fake();
        int i = 1;
        for (; i < args.length && args[i].startsWith("--"); i += 2) {
            switch (args[i]) {
                case "--label":
                    String[] wh = args[i + 1].split("x");
                    fake.label = new int[] {Integer.parseInt(wh[0]), Integer.parseInt(wh[1])};
                    break;
                case "--fail":
                    fake.fail = args[i + 1];
                    break;
                case "--out":
                    fake.out = new File(args[i + 1]);
                    break;
                default:
                    throw new IllegalArgumentException(args[i]);
            }
        }
        Api api = new Api(() -> {
            System.out.println("open");
            return fake;
        });
        String token = "";
        for (; i < args.length; i++) {
            String req = args[i];
            if (req.startsWith("stage:")) {
                BufferedImage img = ImageIO.read(new File(req.substring(6)));
                token = api.stage(argb(img), img.getWidth(), img.getHeight());
                System.out.println("token " + token);
                continue;
            }
            String method = req.substring(0, req.indexOf(':'));
            String target = req.substring(req.indexOf(':') + 1).replace("$", token);
            int q = target.indexOf('?');
            Map<String, String> query = new HashMap<>();
            if (q >= 0) {
                for (String kv : target.substring(q + 1).split("&")) {
                    int eq = kv.indexOf('=');
                    query.put(decode(eq < 0 ? kv : kv.substring(0, eq)), eq < 0 ? "" : decode(kv.substring(eq + 1)));
                }
            }
            Api.Reply r = api.request(method, q < 0 ? target : target.substring(0, q), query::get);
            System.out.println(r.status + " " + r.json);
        }
    }

    /** Records what the app asks of the printer; every call fails with --fail. */
    static final class Fake implements Api.Printer {
        int[] label = {40, 30};
        String fail;
        File out;
        int printed;

        @Override
        public BtPrinter.Status status() throws IOException {
            if (fail != null) {
                throw new IOException(fail);
            }
            return new BtPrinter.Status(false, false, false);
        }

        @Override
        public int[] labelMm() throws IOException {
            status();
            return label;
        }

        @Override
        public void print(Raster.Mono img, int density) throws IOException {
            status();
            File f = new File(out, "print" + (++printed) + ".pbm");
            writePbm(img, f);
            System.out.println("print " + density + " " + f);
        }

        @Override
        public void close() {
            System.out.println("close");
        }
    }

    private static String decode(String s) {
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8.name());
        } catch (java.io.UnsupportedEncodingException e) {
            throw new IllegalStateException(e);
        }
    }

    static int[] argb(BufferedImage img) {
        return img.getRGB(0, 0, img.getWidth(), img.getHeight(), null, 0, img.getWidth());
    }

    /** Binary PBM, 1 = burn. */
    static void writePbm(Raster.Mono img, File f) throws IOException {
        int stride = (img.width + 7) / 8;
        byte[] rows = new byte[stride * img.height];
        for (int y = 0; y < img.height; y++) {
            for (int x = 0; x < img.width; x++) {
                if (img.burn[y * img.width + x]) {
                    rows[y * stride + x / 8] |= (byte) (0x80 >> (x % 8));
                }
            }
        }
        try (OutputStream o = new FileOutputStream(f)) {
            o.write(("P4\n" + img.width + " " + img.height + "\n").getBytes(StandardCharsets.US_ASCII));
            o.write(rows);
        }
    }
}
