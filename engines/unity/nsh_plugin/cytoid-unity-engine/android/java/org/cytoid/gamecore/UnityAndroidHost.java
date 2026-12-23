package org.cytoid.gamecore;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.os.Bundle;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Java helpers the Rust bridge calls through JNI: probing the Unity classes,
 * tracking the exclusive Unity Activity's lifecycle, launching/returning to
 * it, and dispatching host to engine messages through {@code UnitySendMessage}.
 *
 * <p>Pure Android SDK on purpose: no AndroidX, no Kotlin, no Flutter.
 */
public final class UnityAndroidHost {
    private static final String TAG = "UnityAndroidHost";
    private static final String UNITY_ACTIVITY = "me.tigerhix.cytoid.CytoidPluginActivity";
    private static final String UNITY_PLAYER = "com.unity3d.player.UnityPlayer";

    private static boolean lifecycleRegistered = false;

    private UnityAndroidHost() {}

    /** Whether both the Unity player and the Cytoid Unity Activity classes load. */
    public static boolean isUnityAvailable() {
        try {
            Class.forName(UNITY_PLAYER);
            Class.forName(UNITY_ACTIVITY);
            return true;
        } catch (ClassNotFoundException | LinkageError e) {
            return false;
        }
    }

    private static boolean isUnityActivity(Activity activity) {
        return UNITY_ACTIVITY.equals(activity.getClass().getName());
    }

    /** Registers the application-wide Activity lifecycle callbacks once. */
    public static void registerLifecycle(Application app) {
        synchronized (UnityAndroidHost.class) {
            if (lifecycleRegistered) {
                return;
            }
            lifecycleRegistered = true;
        }
        app.registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            @Override
            public void onActivityCreated(Activity activity, Bundle savedInstanceState) {
                if (isUnityActivity(activity)) {
                    Log.i(TAG, "Unity activity created: " + activity.getClass().getName());
                    nativeOnUnityActivityCreated(activity);
                }
            }

            @Override
            public void onActivityStarted(Activity activity) {}

            @Override
            public void onActivityResumed(Activity activity) {
                if (isUnityActivity(activity)) {
                    Log.i(TAG, "Unity activity resumed");
                    nativeOnUnityActivityResumed(activity);
                }
            }

            @Override
            public void onActivityPaused(Activity activity) {
                if (isUnityActivity(activity)) {
                    Log.i(TAG, "Unity activity paused");
                    nativeOnUnityActivityPaused(activity);
                }
            }

            @Override
            public void onActivityStopped(Activity activity) {}

            @Override
            public void onActivitySaveInstanceState(Activity activity, Bundle outState) {}

            @Override
            public void onActivityDestroyed(Activity activity) {
                if (isUnityActivity(activity)) {
                    Log.i(TAG, "Unity activity destroyed");
                    nativeOnUnityActivityDestroyed(activity);
                }
            }
        });
    }

    /** Launches the exclusive Unity Activity, or brings a warm-resident one to front. */
    public static void launchUnityActivity(Activity hostActivity) {
        Intent intent = new Intent();
        intent.setClassName(hostActivity.getPackageName(), UNITY_ACTIVITY);
        intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        hostActivity.startActivity(intent);
    }

    /** Returns to the host Activity, leaving the Unity Activity warm-resident. */
    public static void returnToHostActivity(Activity hostActivity) {
        Intent intent = new Intent(hostActivity, hostActivity.getClass());
        intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        hostActivity.startActivity(intent);
    }

    /**
     * Copies a bundled asset directory into the app cache and returns its
     * {@code file://} root URI (with a trailing slash). The asset root is
     * probed under the bare prefix, {@code assets/}, {@code nsh/}, and
     * {@code nsh/assets/}. A previous copy is reused when the
     * {@code .materialized} sentinel exists; otherwise the directory is
     * copied recursively and the sentinel is written last.
     */
    public static String extractAssetDirectory(Context context, String assetPrefix, String destSubdir)
            throws IOException {
        String normalized = assetPrefix == null ? "" : assetPrefix.replaceAll("^/+", "").replaceAll("/+$", "");
        AssetManager assets = context.getAssets();
        String matchedDir = null;
        String matchedZip = null;
        List<String> checked = new ArrayList<String>() {
            @Override
            public String toString() {
                return String.join(", ", this);
            }
        };
        for (String candidate : new String[] {
            normalized,
            "assets/" + normalized,
            "nsh/" + normalized,
            "nsh/assets/" + normalized,
        }) {
            if (!checked.contains(candidate)) {
                checked.add(candidate);
            }
            String[] children;
            try {
                children = assets.list(candidate);
            } catch (IOException e) {
                children = null;
            }
            if (children != null && children.length > 0) {
                matchedDir = candidate;
                break;
            }
            if (candidate.endsWith(".cytoidlevel") || candidate.endsWith(".zip")) {
                try (InputStream probe = assets.open(candidate)) {
                    matchedZip = candidate;
                    break;
                } catch (IOException ignored) {
                }
            }
        }
        if (matchedDir == null && matchedZip == null) {
            throw new IOException(
                    "Asset not found for '" + normalized + "'; checked: " + checked);
        }

        File destDir = new File(new File(context.getCacheDir(), "cytoid"), destSubdir);
        File sentinel = new File(destDir, ".materialized");
        if (destDir.isDirectory() && sentinel.isFile()) {
            return directoryUri(destDir);
        }

        if (!destDir.isDirectory() && !destDir.mkdirs()) {
            throw new IOException("Cannot create directory: " + destDir);
        }
        if (matchedDir != null) {
            copyAssetDirectory(assets, matchedDir, destDir);
        } else {
            extractAssetZip(assets, matchedZip, destDir);
        }

        // Written last so the sentinel only exists after a complete copy.
        if (!sentinel.createNewFile() && !sentinel.isFile()) {
            throw new IOException("Cannot create sentinel: " + sentinel);
        }
        return directoryUri(destDir);
    }

    private static void extractAssetZip(AssetManager assets, String assetPath, File destDir)
            throws IOException {
        String destCanonical = destDir.getCanonicalPath();
        if (!destCanonical.endsWith(File.separator)) {
            destCanonical = destCanonical + File.separator;
        }
        byte[] buffer = new byte[16 * 1024];
        try (ZipInputStream zis = new ZipInputStream(assets.open(assetPath))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null || name.isEmpty() || name.startsWith("__MACOSX/")) {
                    zis.closeEntry();
                    continue;
                }
                File outFile = new File(destDir, name);
                String outCanonical = outFile.getCanonicalPath();
                if (!outCanonical.startsWith(destCanonical)) {
                    throw new IOException("Zip entry escapes target directory: " + name);
                }
                if (entry.isDirectory()) {
                    if (!outFile.isDirectory() && !outFile.mkdirs()) {
                        throw new IOException("Cannot create directory: " + outFile);
                    }
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                        throw new IOException("Cannot create directory: " + parent);
                    }
                    try (FileOutputStream out = new FileOutputStream(outFile)) {
                        int read;
                        while ((read = zis.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private static void copyAssetDirectory(AssetManager assets, String assetPath, File destDir)
            throws IOException {
        String[] children = assets.list(assetPath);
        if (children == null || children.length == 0) {
            if (!destDir.isDirectory() && !destDir.mkdirs()) {
                throw new IOException("Cannot create directory: " + destDir);
            }
            return;
        }
        if (!destDir.isDirectory() && !destDir.mkdirs()) {
            throw new IOException("Cannot create directory: " + destDir);
        }
        for (String child : children) {
            String childAssetPath = assetPath + "/" + child;
            File childDest = new File(destDir, child);
            String[] grandchildren = assets.list(childAssetPath);
            if (grandchildren != null && grandchildren.length > 0) {
                copyAssetDirectory(assets, childAssetPath, childDest);
                continue;
            }
            InputStream input;
            try {
                input = assets.open(childAssetPath);
            } catch (IOException e) {
                // AssetManager.list returns an empty array for an empty directory too.
                if (!childDest.isDirectory() && !childDest.mkdirs()) {
                    throw e;
                }
                continue;
            }
            try (InputStream in = input;
                    FileOutputStream out = new FileOutputStream(childDest)) {
                byte[] buffer = new byte[16 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
            }
        }
    }

    private static String directoryUri(File dir) {
        String uri = dir.toURI().toString();
        // Java's File.toURI() emits `file:/path/...` (single slash), which
        // .NET's `new Uri(...)` in Unity's GameLaunchVfs rejects with
        // "The Authority/Host could not be parsed." Normalize to `file:///`.
        if (uri.startsWith("file:/") && !uri.startsWith("file:///")) {
            uri = "file:///" + uri.substring("file:/".length());
        }
        return uri.endsWith("/") ? uri : uri + "/";
    }

    /**
     * Delivers one JSON envelope to Unity's {@code UnitySendMessage}.
     * Failures are wrapped in an {@link IllegalStateException} whose message
     * carries only the exception type and the first line of its message.
     */
    public static void sendToUnity(String gameObject, String method, String json) {
        try {
            Class.forName(UNITY_PLAYER)
                .getMethod("UnitySendMessage", String.class, String.class, String.class)
                .invoke(null, gameObject, method, json);
        } catch (Throwable t) {
            if (t instanceof InvocationTargetException) {
                Throwable cause = ((InvocationTargetException) t).getCause();
                if (cause != null) {
                    t = cause;
                }
            }
            throw new IllegalStateException(describe(t));
        }
    }

    private static String describe(Throwable t) {
        String simpleName = t.getClass().getSimpleName();
        if (simpleName.isEmpty()) {
            simpleName = t.getClass().getName();
        }
        String message = t.getMessage();
        if (message == null || message.isEmpty()) {
            return simpleName;
        }
        int newline = message.indexOf('\n');
        String firstLine = (newline < 0 ? message : message.substring(0, newline)).trim();
        if (firstLine.isEmpty()) {
            return simpleName;
        }
        return simpleName + ": " + firstLine;
    }

    public static native void nativeOnUnityActivityCreated(Activity activity);

    public static native void nativeOnUnityActivityPaused(Activity activity);

    public static native void nativeOnUnityActivityResumed(Activity activity);

    public static native void nativeOnUnityActivityDestroyed(Activity activity);
}
