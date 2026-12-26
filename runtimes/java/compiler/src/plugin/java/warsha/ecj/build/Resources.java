package warsha.ecj.build;

import java.util.ArrayList;
import java.util.List;

import org.teavm.classlib.ResourceSupplier;
import org.teavm.classlib.ResourceSupplierContext;

/** The files ECJ reads from its own jar: its parser tables, Unicode tables and messages. */
public final class Resources implements ResourceSupplier {
    @Override
    public String[] supplyResources(ResourceSupplierContext context) {
        List<String> names = new ArrayList<>();
        String root = "org/eclipse/jdt/internal/compiler/";
        for (int i = 1; i <= 24; i++) names.add(root + "parser/parser" + i + ".rsc");
        names.add(root + "parser/readableNames.props");
        for (String set : List.of("unicode", "unicode13")) {
            for (String part : List.of("start0", "start1", "start2", "start3", "part0", "part1", "part2", "part3", "part14")) {
                names.add(root + "parser/" + set + "/" + part + ".rsc");
            }
        }
        names.add(root + "messages.properties");
        names.add(root + "problem/messages.properties");
        names.removeIf(name -> context.getClassLoader().getResource(name) == null);
        return names.toArray(new String[0]);
    }
}
