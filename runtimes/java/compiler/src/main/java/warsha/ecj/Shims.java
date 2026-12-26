package warsha.ecj;

import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Locale;
import java.util.Properties;
import java.util.ResourceBundle;

/** JDK methods ECJ calls that TeaVM's class library lacks; warsha.ecj.build.Patches redirects the calls here. */
public final class Shims {
    private Shims() {
    }

    /** Runtime.Version.parse: only used to reject a -source newer than ECJ knows, and it is always 17. */
    public static Runtime.Version version(String text) {
        throw new IllegalStateException(text);
    }

    /** Arrays.compare(char[], char[]). */
    public static int compare(char[] a, char[] b) {
        int common = Math.min(a.length, b.length);
        for (int i = 0; i < common; i++) if (a[i] != b[i]) return a[i] - b[i];
        return a.length - b.length;
    }

    /** Thread.sleep: ECJ waits for its other thread in one place, and there is none. */
    public static void sleep(long millis) {
    }

    /** ResourceBundle.getBundle over a .properties file, which TeaVM does not look for. ECJ ships English only. */
    public static ResourceBundle bundle(String name, Locale locale) {
        Properties messages = new Properties();
        try (InputStream in = Shims.class.getResourceAsStream("/" + name.replace('.', '/') + ".properties")) {
            messages.load(in);
        } catch (IOException e) {
            throw new IllegalStateException(name, e);
        }
        return new ResourceBundle() {
            @Override
            protected Object handleGetObject(String key) {
                return messages.getProperty(key);
            }

            @Override
            public Enumeration<String> getKeys() {
                return Collections.enumeration(messages.stringPropertyNames());
            }
        };
    }
}
