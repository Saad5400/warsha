package org.eclipse.jdt.internal.compiler;

import org.eclipse.jdt.internal.compiler.env.ICompilationUnit;

/** Warsha's stand-in for ECJ's threaded file reader: the sources are already in memory. */
public class ReadManager {
    public ReadManager(ICompilationUnit[] files, int length) {
    }

    public char[] getContents(ICompilationUnit unit) {
        return unit.getContents();
    }

    public void shutdown() {
    }
}
