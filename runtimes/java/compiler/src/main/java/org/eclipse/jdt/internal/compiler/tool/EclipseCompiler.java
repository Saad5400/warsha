package org.eclipse.jdt.internal.compiler.tool;

/** Warsha's stand-in for ECJ's javax.tools front end; the compiler proper only borrows these two from it. */
public final class EclipseCompiler {
    public static final RuntimeException UNSUPPORTED_OPERATION = new RuntimeException();
    public static final RuntimeException UNEXPECTED_CONTROL_FLOW = new RuntimeException();

    private EclipseCompiler() {
    }
}
