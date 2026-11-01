package qrsort.app;

/** A label image as the print bridge treats it: centered on the loaded label, shrunk with its
 *  aspect kept if it does not fit, then 1-bit. */
final class Labels {
    static final int DOTS_PER_MM = 8;

    private Labels() {}

    /** The image (ARGB pixels, row-major) on a label of labelW x labelH dots; transparent counts
     *  as white, then any pixel darker than mid gray burns. */
    static Raster.Mono fit(int[] argb, int w, int h, int labelW, int labelH) {
        int[] size = fitSize(w, h, labelW, labelH);
        int nw = size[0], nh = size[1];
        float[] img = shrink(gray(argb), w, h, nw, nh);
        boolean[] burn = new boolean[labelW * labelH];
        int ox = (labelW - nw) / 2, oy = (labelH - nh) / 2;
        for (int y = 0; y < nh; y++) {
            for (int x = 0; x < nw; x++) {
                burn[(oy + y) * labelW + ox + x] = img[y * nw + x] < 127.5f;
            }
        }
        return new Raster.Mono(labelW, labelH, burn);
    }

    /** Luma as Pillow's "L" conversion computes it, over a white background. */
    static float[] gray(int[] argb) {
        float[] out = new float[argb.length];
        for (int i = 0; i < argb.length; i++) {
            int c = argb[i], a = c >>> 24;
            int l = (((c >> 16) & 0xFF) * 19595 + ((c >> 8) & 0xFF) * 38470 + (c & 0xFF) * 7471
                    + 0x8000) >> 16;
            out[i] = (l * a + 255 * (255 - a)) / 255f;
        }
        return out;
    }

    /** The size a w x h image shrinks to inside bw x bh, picked the way Pillow's thumbnail()
     *  picks it: the side that limits is the box's, the other the closest-aspect whole number. */
    static int[] fitSize(int w, int h, int bw, int bh) {
        if (w <= bw && h <= bh) {
            return new int[] {w, h};
        }
        double aspect = (double) w / h;
        if ((double) bw / bh >= aspect) {
            int lo = (int) Math.floor(bh * aspect), hi = (int) Math.ceil(bh * aspect);
            int x = Math.abs(aspect - (double) lo / bh) <= Math.abs(aspect - (double) hi / bh) ? lo : hi;
            return new int[] {Math.max(x, 1), bh};
        }
        int lo = (int) Math.floor(bw / aspect), hi = (int) Math.ceil(bw / aspect);
        int y = heightError(aspect, bw, lo) <= heightError(aspect, bw, hi) ? lo : hi;
        return new int[] {bw, Math.max(y, 1)};
    }

    private static double heightError(double aspect, int bw, int h) {
        return h == 0 ? 0 : Math.abs(aspect - (double) bw / h);
    }

    /** Area-average downscaling, rows then columns; the same image when the size is unchanged. */
    static float[] shrink(float[] src, int w, int h, int nw, int nh) {
        if (nw == w && nh == h) {
            return src;
        }
        float[] rows = new float[nw * h];
        for (int y = 0; y < h; y++) {
            resample(src, y * w, 1, w, rows, y * nw, 1, nw);
        }
        float[] out = new float[nw * nh];
        for (int x = 0; x < nw; x++) {
            resample(rows, x, nw, h, out, x, nw, nh);
        }
        return out;
    }

    /** n samples, stride apart, averaged down to m (m <= n) by the share of each one covered. */
    private static void resample(float[] src, int srcAt, int srcStride, int n,
                                 float[] dst, int dstAt, int dstStride, int m) {
        double scale = (double) n / m;
        for (int i = 0; i < m; i++) {
            double a = i * scale, b = a + scale, sum = 0;
            for (int j = (int) a; j < Math.min(n, (int) Math.ceil(b)); j++) {
                sum += (Math.min(b, j + 1) - Math.max(a, j)) * src[srcAt + j * srcStride];
            }
            dst[dstAt + i * dstStride] = (float) (sum / scale);
        }
    }
}
