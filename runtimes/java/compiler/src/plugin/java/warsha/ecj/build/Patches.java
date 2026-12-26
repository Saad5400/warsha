package warsha.ecj.build;

import java.util.Map;
import java.util.Set;

import org.teavm.model.BasicBlock;
import org.teavm.model.ClassHolder;
import org.teavm.model.ClassHolderTransformer;
import org.teavm.model.ClassHolderTransformerContext;
import org.teavm.model.Instruction;
import org.teavm.model.MethodHolder;
import org.teavm.model.MethodReference;
import org.teavm.model.ValueType;
import org.teavm.model.emit.ProgramEmitter;
import org.teavm.model.instructions.InvokeInstruction;
import org.teavm.vm.spi.TeaVMHost;
import org.teavm.vm.spi.TeaVMPlugin;

/**
 * Cuts ECJ off from what does not exist in a browser, on the way into the
 * WebAssembly compiler (ecj.jar itself stays as released): methods that read
 * files do nothing, and calls to JDK methods TeaVM lacks go to warsha.ecj.Shims.
 * Nothing here is reachable with Warsha's options and in-memory sources.
 */
public final class Patches implements TeaVMPlugin, ClassHolderTransformer {
    private static final String ECJ = "org.eclipse.jdt.internal.compiler.";

    /** Class -> methods that return null, false or nothing. */
    private static final Map<String, Set<String>> EMPTY = Map.of(
            ECJ + "classfmt.ExternalAnnotationProvider", Set.of("initialize"),
            ECJ + "util.Util", Set.of("getFileCharContent"),
            ECJ + "parser.AbstractCommentParser", Set.of("readFileWithRegions"));

    private static final Map<MethodReference, MethodReference> REDIRECT = Map.of(
            new MethodReference("java.lang.Runtime$Version", "parse", ValueType.parse(String.class),
                    ValueType.object("java.lang.Runtime$Version")),
            new MethodReference("warsha.ecj.Shims", "version", ValueType.parse(String.class),
                    ValueType.object("java.lang.Runtime$Version")),
            new MethodReference("java.util.Arrays", "compare", ValueType.parse(char[].class), ValueType.parse(char[].class),
                    ValueType.INTEGER),
            new MethodReference("warsha.ecj.Shims", "compare", ValueType.parse(char[].class), ValueType.parse(char[].class),
                    ValueType.INTEGER),
            new MethodReference("java.util.ResourceBundle", "getBundle", ValueType.parse(String.class),
                    ValueType.object("java.util.Locale"), ValueType.object("java.util.ResourceBundle")),
            new MethodReference("warsha.ecj.Shims", "bundle", ValueType.parse(String.class),
                    ValueType.object("java.util.Locale"), ValueType.object("java.util.ResourceBundle")),
            new MethodReference("java.lang.Thread", "sleep", ValueType.LONG, ValueType.VOID),
            new MethodReference("warsha.ecj.Shims", "sleep", ValueType.LONG, ValueType.VOID));

    @Override
    public void install(TeaVMHost host) {
        host.add(this);
    }

    @Override
    public void transformClass(ClassHolder cls, ClassHolderTransformerContext context) {
        if (!cls.getName().startsWith(ECJ)) return;
        Set<String> empty = EMPTY.getOrDefault(cls.getName(), Set.of());
        for (MethodHolder method : cls.getMethods()) {
            if (empty.contains(method.getName())) {
                ProgramEmitter program = ProgramEmitter.create(method, context.getHierarchy());
                if (method.getResultType() == ValueType.VOID) program.exit();
                else if (method.getResultType() == ValueType.BOOLEAN) program.constant(0).returnValue();
                else program.constantNull(Object.class).cast(method.getResultType()).returnValue();
            } else if (method.getProgram() != null) {
                redirect(method);
            }
        }
    }

    private static void redirect(MethodHolder method) {
        for (BasicBlock block : method.getProgram().getBasicBlocks()) {
            for (Instruction instruction : block) {
                if (!(instruction instanceof InvokeInstruction)) continue;
                InvokeInstruction call = (InvokeInstruction) instruction;
                MethodReference to = REDIRECT.get(call.getMethod());
                if (to != null) call.setMethod(to);
            }
        }
    }
}
