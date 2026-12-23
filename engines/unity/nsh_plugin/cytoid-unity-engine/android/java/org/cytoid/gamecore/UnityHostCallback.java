package org.cytoid.gamecore;

/**
 * Entry point Unity's C# {@code NativeBridgeMessenger} calls through JNI
 * ({@code AndroidJavaClass("org.cytoid.gamecore.UnityHostCallback").CallStatic("onMessage", json)}).
 */
public final class UnityHostCallback {
    private UnityHostCallback() {}

    public static void onMessage(String json) {
        nativeOnMessage(json);
    }

    public static native void nativeOnMessage(String json);
}
