package sa.sb.warsha;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "DocumentExport")
public class DocumentExport extends Plugin {
    private File stagedFile(PluginCall call) throws IOException {
        File root = new File(getContext().getCacheDir(), "exports").getCanonicalFile();
        File file = new File(root, call.getString("path", "")).getCanonicalFile();
        if (!file.getPath().startsWith(root.getPath() + File.separator) || !file.isFile()) {
            throw new IOException("Export file is missing");
        }
        return file;
    }

    @PluginMethod
    public void save(PluginCall call) {
        try {
            File file = stagedFile(call);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(call.getString("type", "application/octet-stream"))
                .putExtra(Intent.EXTRA_TITLE, file.getName());
            startActivityForResult(call, intent, "destination");
        } catch (Exception error) {
            call.reject("Could not open the file picker", error);
        }
    }

    @ActivityCallback
    private void destination(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            call.reject("Save canceled", "CANCELED");
            return;
        }
        if (!"content".equals(uri.getScheme())) {
            call.reject("Invalid document destination");
            return;
        }
        bridge.execute(() -> {
            try (FileInputStream input = new FileInputStream(stagedFile(call));
                 OutputStream output = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException("Destination unavailable");
                byte[] buffer = new byte[32768];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            } catch (Exception error) {
                call.reject("Could not write the file", error);
                return;
            }
            call.resolve();
        });
    }
}
