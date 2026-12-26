package org.teavm.classlib.java.lang;

/** java.lang.ExceptionInInitializerError, which TeaVM's class library lacks (its naming convention maps this one). */
public class TExceptionInInitializerError extends LinkageError {
    private static final long serialVersionUID = 1L;

    public TExceptionInInitializerError() {
    }

    public TExceptionInInitializerError(String message) {
        super(message);
    }
}
