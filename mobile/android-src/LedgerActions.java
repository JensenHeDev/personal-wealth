package com.personalledger.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

final class LedgerActions {
    private static final String PREFIX = "com.personalledger.app.";
    private static final String CHANNEL = "ledger-reminder";
    private final Activity activity;
    private long lastReminder = -30000;

    LedgerActions(Activity activity) { this.activity = activity; }

    private Intent intent(String action) {
        return new Intent(activity, activity.getClass()).setAction(PREFIX + action)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    }

    // 外部 Intent 至多产生固定的界面意图，不能携带业务参数、路径或命令。
    static String consume(Intent intent, boolean bundled) {
        if (intent == null) return null;
        String action = intent.getAction();
        for (String name : new String[] { "open-settings", "quick-checkin", "reminder-click" }) {
            if ((PREFIX + name).equals(action)) {
                intent.setAction(Intent.ACTION_MAIN);
                return bundled || "open-settings".equals(name) ? name : null;
            }
        }
        return null;
    }

    void shortcuts(boolean bundled) {
        if (Build.VERSION.SDK_INT < 25) return;
        try {
            ShortcutManager manager = activity.getSystemService(ShortcutManager.class);
            if (manager == null) return;
            List<ShortcutInfo> shortcuts = new ArrayList<>();
            for (String name : new String[] { "open-settings", "quick-checkin" }) {
                boolean settings = "open-settings".equals(name);
                if (!bundled && !settings) {
                    manager.removeDynamicShortcuts(Collections.singletonList(name));
                    continue;
                }
                shortcuts.add(new ShortcutInfo.Builder(activity, name)
                    .setShortLabel(settings ? (bundled ? activity.getString(R.string.ledger_settings) : activity.getString(R.string.ledger_connection)) : activity.getString(R.string.ledger_checkin))
                    .setIcon(Icon.createWithResource(activity, activity.getApplicationInfo().icon))
                    .setIntent(intent(name)).build());
            }
            manager.addDynamicShortcuts(shortcuts);
        } catch (RuntimeException ignored) { /* 启动器限制不影响正常启动 */ }
    }

    boolean reminderSupported() {
        if (activity.getSystemService(NotificationManager.class) == null) return false;
        if (Build.VERSION.SDK_INT < 33) return true;
        try {
            String[] requested = activity.getPackageManager().getPackageInfo(activity.getPackageName(),
                PackageManager.GET_PERMISSIONS).requestedPermissions;
            return requested != null && Arrays.asList(requested).contains(Manifest.permission.POST_NOTIFICATIONS);
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        }
    }

    boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED;
    }

    String remind() {
        if (SystemClock.elapsedRealtime() - lastReminder < 30000) return "BUSY";
        if (needsPermission() || !NotificationManagerCompat.from(activity).areNotificationsEnabled()) {
            return "PERMISSION_DENIED";
        }
        NotificationManager manager = activity.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, activity.getString(R.string.ledger_channel), NotificationManager.IMPORTANCE_LOW));
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return "PERMISSION_DENIED";
        }
        PendingIntent click = PendingIntent.getActivity(activity, 1, intent("reminder-click"),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        manager.notify(1, new NotificationCompat.Builder(activity, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_reminder).setContentTitle(activity.getString(R.string.ledger_title))
            .setContentText(activity.getString(R.string.ledger_reminder)).setAutoCancel(true).setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setContentIntent(click).build());
        lastReminder = SystemClock.elapsedRealtime();
        return null;
    }
}
