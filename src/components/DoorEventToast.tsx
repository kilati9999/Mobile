import { Ionicons } from "@expo/vector-icons";
import * as Notifications from "expo-notifications";
import React, { useEffect, useRef, useState } from "react";
import { Animated, AppState, Platform, StyleSheet, Text, TouchableOpacity, Vibration, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getDoorEvents } from "../api/client";
import type { DoorEvent } from "../api/types";
import { usePolling } from "../hooks/usePolling";
import { colors, radius, spacing } from "../theme";

const POLL_MS = 3000;
const SHOW_MS = 8000; // banner tự ẩn sau bấy nhiêu ms
const MAX_AGE_S = 120; // sự kiện cũ hơn (vd lúc mở app) thì không báo
const CHANNEL = "door";

// App đang mở -> chỉ hiện banner trong app (không bắn thêm thông báo hệ thống trùng)
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowAlert: false, shouldPlaySound: false, shouldSetBadge: false }),
});

let setupDone = false;
async function setupNotifications() {
  if (setupDone) return;
  setupDone = true;
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: "Cửa cuốn (khuôn mặt)",
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 300, 200, 300],
      });
    }
    const cur = await Notifications.getPermissionsAsync();
    if (!cur.granted && cur.canAskAgain) await Notifications.requestPermissionsAsync();
  } catch {
    // máy không hỗ trợ / bị chặn -> vẫn còn banner trong app
  }
}

function titleOf(e: DoorEvent): string {
  return e.kind === "door_open" ? "Cửa cuốn đã MỞ" : "Cửa cuốn đã ĐÓNG";
}

function bodyOf(e: DoorEvent): string {
  const who = e.user_name || "Người đã đăng ký";
  const pct = e.confidence != null ? ` (khuôn mặt ${Math.round(e.confidence * 100)}%)` : "";
  return `${who}${pct} · ${e.time}`;
}

/**
 * Cửa cuốn mở / đóng bằng khuôn mặt + Like (camera cửa -> server gc /api/door-events):
 * hiện banner trên mọi màn hình + rung ngắn; app đang chạy nền thì bắn thông báo hệ thống.
 * Lưu ý: app phải đang chạy (mở hoặc chạy nền) - tắt hẳn app thì không nhận được.
 */
export default function DoorEventToast() {
  const insets = useSafeAreaInsets();
  const { data } = usePolling<DoorEvent[]>(getDoorEvents, POLL_MS);
  const lastId = useRef<number | null>(null);
  const [shown, setShown] = useState<DoorEvent | null>(null);
  const fade = useRef(new Animated.Value(0)).current;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setupNotifications();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!data) return;
    const maxId = data.reduce((m, e) => Math.max(m, e.id), 0);
    if (lastId.current === null) {
      lastId.current = maxId; // lần tải đầu: chỉ ghi nhớ, không báo sự kiện cũ
      return;
    }
    const now = Date.now() / 1000;
    const fresh = data
      .filter((e) => e.id > (lastId.current as number) && now - e.ts < MAX_AGE_S)
      .sort((a, b) => a.id - b.id);
    lastId.current = Math.max(lastId.current, maxId);
    if (!fresh.length) return;

    const latest = fresh[fresh.length - 1];
    if (AppState.currentState === "active") {
      setShown(latest);
      Vibration.vibrate([0, 250, 150, 250]);
      Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(hide, SHOW_MS);
    } else {
      fresh.forEach((e) => {
        Notifications.scheduleNotificationAsync({
          content: { title: titleOf(e), body: bodyOf(e), sound: true },
          trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null,
        }).catch(() => {});
      });
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  function hide() {
    Animated.timing(fade, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => setShown(null));
  }

  if (!shown) return null;
  const open = shown.kind === "door_open";
  const tint = open ? colors.good : colors.accent;

  return (
    <Animated.View style={[styles.wrap, { top: insets.top + spacing.sm, opacity: fade }]} pointerEvents="box-none">
      <TouchableOpacity activeOpacity={0.85} onPress={hide} style={[styles.card, { borderColor: tint }]}>
        <Ionicons name={open ? "lock-open" : "lock-closed"} size={22} color={tint} />
        <View style={styles.textBox}>
          <Text style={[styles.title, { color: tint }]}>{titleOf(shown)}</Text>
          <Text style={styles.body} numberOfLines={2}>
            {bodyOf(shown)}
          </Text>
        </View>
        <Ionicons name="close" size={18} color={colors.textFaint} />
      </TouchableOpacity>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: spacing.md, right: spacing.md, zIndex: 900, elevation: 900 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderWidth: 1.5,
    borderRadius: radius.md,
    padding: spacing.md,
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  textBox: { flex: 1 },
  title: { fontSize: 14, fontWeight: "800" },
  body: { color: colors.text, fontSize: 12.5, marginTop: 2 },
});
