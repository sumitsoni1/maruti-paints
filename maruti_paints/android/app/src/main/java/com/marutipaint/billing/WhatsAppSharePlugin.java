package com.marutipaint.billing;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/**
 * Sends a PDF straight to WhatsApp (or WhatsApp Business), opening the
 * customer's chat when their number is known. Rejects if neither app is
 * installed so the caller can fall back to the normal share sheet.
 */
@CapacitorPlugin(name = "WhatsAppShare")
public class WhatsAppSharePlugin extends Plugin {

    private static final String[] PACKAGES = { "com.whatsapp", "com.whatsapp.w4b" };

    @PluginMethod
    public void share(PluginCall call) {
        String url = call.getString("url");
        String phone = call.getString("phone", "");
        String text = call.getString("text", "");
        if (url == null) {
            call.reject("No file to share");
            return;
        }

        File file = new File(Uri.parse(url).getPath());
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);

        for (String pkg : PACKAGES) {
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("application/pdf");
            intent.putExtra(Intent.EXTRA_STREAM, uri);
            if (!text.isEmpty()) intent.putExtra(Intent.EXTRA_TEXT, text);
            // Opens the chat with this number directly (digits with country code).
            if (!phone.isEmpty()) intent.putExtra("jid", phone + "@s.whatsapp.net");
            intent.setPackage(pkg);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                getActivity().startActivity(intent);
                JSObject result = new JSObject();
                result.put("app", pkg);
                call.resolve(result);
                return;
            } catch (ActivityNotFoundException ignored) {
                // try the next WhatsApp variant
            }
        }
        call.reject("WhatsApp is not installed on this phone", "NOT_INSTALLED");
    }
}
