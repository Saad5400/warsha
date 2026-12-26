package org.eclipse.jdt.internal.compiler;

import java.util.Collection;

import org.eclipse.jdt.internal.compiler.ast.CompilationUnitDeclaration;

/** Warsha's stand-in for ECJ's second compiler thread, which Compiler.useSingleThread never starts. */
public class ProcessTaskManager implements AutoCloseable {
    public ProcessTaskManager(Compiler compiler, int startingIndex) {
        throw new IllegalStateException("single-threaded");
    }

    public Collection<CompilationUnitDeclaration> removeNextUnits() {
        throw new IllegalStateException("single-threaded");
    }

    CompilationUnitDeclaration getUnitWithError() {
        return null;
    }

    @Override
    public void close() {
    }
}
