package sa.sb.warsha;

import android.content.res.AssetManager;
import android.webkit.WebResourceResponse;
import java.io.FilterInputStream;
import java.io.InputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// Android WebView seeks to the Range start itself, then reads until EOF. Cap
// the end of the stream and report the size of the complete compiler archive.
final class CompilerJar {
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");

    static WebResourceResponse readRange(AssetManager assets, String path, String range) {
        try {
            int size;
            try (InputStream input = assets.open("public" + path)) {
                size = input.available(); // AssetInputStream reports the remaining asset length.
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            Matcher match = RANGE.matcher(range);
            if (match.matches() && !(match.group(1).isEmpty() && match.group(2).isEmpty())) {
                try {
                    long end = match.group(2).isEmpty() ? size - 1 : Long.parseLong(match.group(2));
                    long start;
                    if (match.group(1).isEmpty()) {
                        start = Math.max(0, size - end);
                        end = size - 1;
                    } else {
                        start = Long.parseLong(match.group(1));
                        end = Math.min(end, size - 1);
                    }
                    if (start <= end && start < size) {
                        headers.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
                        headers.put("Content-Length", Long.toString(end - start + 1));
                        return new WebResourceResponse("application/java-archive", null, 206, "Partial Content",
                            headers, new PrefixStream(assets.open("public" + path), end + 1));
                    }
                } catch (NumberFormatException ignored) { /* out-of-bounds request */ }
            }
            headers.put("Content-Range", "bytes */" + size);
            return new WebResourceResponse("application/java-archive", null, 416, "Range Not Satisfiable", headers, null);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", null, 404, "Not Found", new HashMap<>(), null);
        }
    }

    private static final class PrefixStream extends FilterInputStream {
        private long remaining;

        PrefixStream(InputStream input, long length) {
            super(input);
            remaining = length;
        }

        @Override
        public int available() throws IOException { return (int) Math.min(remaining, in.available()); }

        @Override
        public long skip(long count) throws IOException {
            long skipped = in.skip(Math.min(remaining, count));
            remaining -= skipped;
            return skipped;
        }

        @Override
        public int read() throws IOException {
            if (remaining == 0) return -1;
            int value = in.read();
            if (value >= 0) remaining--;
            return value;
        }

        @Override
        public int read(byte[] bytes, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (remaining == 0) return -1;
            int read = in.read(bytes, offset, (int) Math.min(remaining, length));
            if (read > 0) remaining -= read;
            return read;
        }
    }
}
