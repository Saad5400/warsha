package warsha.ecj.build;

import java.util.Collection;
import java.util.List;

import org.teavm.classlib.ReflectionContext;
import org.teavm.classlib.ReflectionSupplier;
import org.teavm.model.FieldReader;
import org.teavm.model.AccessLevel;

/** ECJ fills the static fields of its Messages class by reflection. */
public final class Reflection implements ReflectionSupplier {
    @Override
    public Collection<String> getAccessibleFields(ReflectionContext context, String className) {
        if (!className.equals("org.eclipse.jdt.internal.compiler.util.Messages")) return List.of();
        return context.getClassSource().get(className).getFields().stream()
                .filter(field -> field.getLevel() == AccessLevel.PUBLIC)
                .map(FieldReader::getName).toList();
    }
}
