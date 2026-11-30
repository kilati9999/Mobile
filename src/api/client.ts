import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import type { Account, Device, DoorCmd, DoorEvent, FallAlert, PendingBoard, SensorsResponse, Site, StateResponse, User } from "./types";

const SERVER_URL_KEY = "gesture-home:server-url";

let cachedServerUrl: string | null = null;

function defaultServerUrl(): string {
  return (Constants.expoConfig?.extra?.defaultServerUrl as string) || "http://10.0.2.2:5000";
}

export async function getServerUrl(): Promise<string> {
  if (cachedServerUrl) return cachedServerUrl;
  const stored = await AsyncStorage.getItem(SERVER_URL_KEY);
  cachedServerUrl = stored || defaultServerUrl();
  return cachedServerUrl;
}

export async function setServerUrl(url: string): Promise<void> {
  const trimmed = url.trim().replace(/\/+$/, "");
  cachedServerUrl = trimmed;
  resolvedCamera = null; // IP server đổi -> địa chỉ camera dự phòng cũng đổi
  await AsyncStorage.setItem(SERVER_URL_KEY, trimmed);
}

export async function clearServerUrl(): Promise<void> {
  cachedServerUrl = null;
  resolvedCamera = null;
  await AsyncStorage.removeItem(SERVER_URL_KEY);
}

// ---------------------------------------------------------------------
// Địa chỉ Face Auth API (main.py, server RIÊNG BIỆT với server thiết bị
// ở trên - có thể chạy trên Pi khác, cổng khác). Lưu vào máy giống hệt
// cách lưu địa chỉ server chính, để đổi cổng/IP không cần sửa code.
const FACE_API_URL_KEY = "gesture-home:face-api-url";
let cachedFaceApiUrl: string | null = null;

export async function getFaceApiUrl(): Promise<string> {
  if (cachedFaceApiUrl) return cachedFaceApiUrl;
  const stored = await AsyncStorage.getItem(FACE_API_URL_KEY);
  cachedFaceApiUrl = stored || "http://192.168.1.92:8000";
  return cachedFaceApiUrl;
}

export async function setFaceApiUrl(url: string): Promise<void> {
  const trimmed = url.trim().replace(/\/+$/, "");
  cachedFaceApiUrl = trimmed;
  await AsyncStorage.setItem(FACE_API_URL_KEY, trimmed);
}

// ---------------------------------------------------------------------
// Địa chỉ camera (xem trực tiếp ở tab Trực tiếp). Lưu vào máy, đổi được trong Cài đặt.
const CAMERA_URL_KEY = "gesture-home:camera-url";
export const DEFAULT_CAMERA_URL = "http://100.90.119.70:8090/";
let cachedCameraUrl: string | null = null;

export async function getCameraUrl(): Promise<string> {
  if (cachedCameraUrl) return cachedCameraUrl;
  const stored = await AsyncStorage.getItem(CAMERA_URL_KEY);
  cachedCameraUrl = stored || DEFAULT_CAMERA_URL;
  return cachedCameraUrl;
}

// 3 camera công ty - Pi phát cùng 1 cổng (gesture_control_pi.py, MjpegStreamer):
//   http://<Pi>:8090/      phòng họp      http://<Pi>:8090/door   cửa cuốn      http://<Pi>:8090/hall   camera 8006
export const CAMERA_FEEDS = [
  { key: "room", title: "Phòng họp · cam 8000", path: "" },
  { key: "door", title: "Cửa cuốn · cam 8002", path: "door" },
  { key: "hall", title: "Camera 8006", path: "hall" },
] as const;

/** Ghép địa chỉ Pi (lưu trong Cài đặt) với đường dẫn kênh camera. */
export function cameraFeedUrl(base: string, path: string): string {
  const m = base.trim().match(/^(https?:\/\/[^/?#]+)/);
  const origin = m ? m[1] : base.trim().replace(/\/+$/, "");
  return `${origin}/${path}`;
}

export async function setCameraUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  cachedCameraUrl = trimmed;
  resolvedCamera = null;
  await AsyncStorage.setItem(CAMERA_URL_KEY, trimmed);
}

// ---- Tự chọn địa chỉ camera dùng được --------------------------------
// Địa chỉ camera mặc định là IP Tailscale của Pi. Khi điện thoại tắt Tailscale
// nhưng đang cùng WiFi với Pi, thử thêm IP của địa chỉ server (Cài đặt) với
// cùng cổng camera (8090) - Pi chạy cả server lẫn camera nên IP LAN dùng được.

export interface CameraOrigin {
  /** origin dùng để xem, ví dụ http://192.168.3.122:8090 */
  origin: string;
  /** true = đang dùng IP của server thay cho địa chỉ camera đã lưu */
  fallback: boolean;
  /** false = không địa chỉ nào phản hồi (vẫn trả origin đã lưu để hiện lỗi) */
  reachable: boolean;
}

const CAMERA_PROBE_TIMEOUT_MS = 4000;
const CAMERA_RESOLVE_TTL_MS = 60000;
let resolvedCamera: { at: number; promise: Promise<CameraOrigin> } | null = null;

function parseOrigin(url: string): { protocol: string; host: string; port: string } | null {
  const m = url.trim().match(/^(https?):\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i);
  if (!m) return null;
  const protocol = m[1].toLowerCase();
  return { protocol, host: m[2], port: m[3] || (protocol === "https" ? "443" : "80") };
}

/** Bất kỳ phản hồi HTTP nào = mạng thông; chỉ lỗi mạng/timeout mới là thất bại. */
async function probeCamera(origin: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CAMERA_PROBE_TIMEOUT_MS);
  try {
    // "/" của server camera là trang HTML nhỏ (không phải luồng MJPEG) - nhẹ để thử.
    await fetch(`${origin}/`, { signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function doResolveCamera(): Promise<CameraOrigin> {
  const cameraUrl = await getCameraUrl();
  const cam = parseOrigin(cameraUrl);
  const primary = cameraFeedUrl(cameraUrl, "").replace(/\/+$/, "");
  if (!cam) return { origin: primary, fallback: false, reachable: false };

  let alt: string | null = null;
  const srv = parseOrigin(await getServerUrl());
  if (srv && srv.host.toLowerCase() !== cam.host.toLowerCase()) {
    alt = `${cam.protocol}://${srv.host}:${cam.port}`;
  }

  // Thử song song; ưu tiên địa chỉ đã lưu nếu cả hai cùng được.
  const [okPrimary, okAlt] = await Promise.all([probeCamera(primary), alt ? probeCamera(alt) : Promise.resolve(false)]);
  if (okPrimary) return { origin: primary, fallback: false, reachable: true };
  if (alt && okAlt) return { origin: alt, fallback: true, reachable: true };
  return { origin: primary, fallback: false, reachable: false };
}

/** Địa chỉ camera dùng được (dùng chung cho cả 3 khung, nhớ 60 giây). force = thử lại ngay. */
export function resolveCameraOrigin(force = false): Promise<CameraOrigin> {
  const now = Date.now();
  if (!force && resolvedCamera && now - resolvedCamera.at < CAMERA_RESOLVE_TTL_MS) {
    return resolvedCamera.promise;
  }
  const promise = doResolveCamera();
  resolvedCamera = { at: now, promise };
  // Không nhớ kết quả "không kết nối được" - lần sau thử lại từ đầu.
  promise.then((r) => {
    if (!r.reachable && resolvedCamera?.promise === promise) resolvedCamera = null;
  });
  return promise;
}

// API_KEY tuỳ chọn của main.py (biến môi trường API_KEY trên Pi) - nếu
// Pi có đặt, mọi request /register /verify /users /history phải kèm
// header X-API-Key đúng giá trị đó. Để trống nếu Pi không đặt API_KEY.
const FACE_API_KEY_KEY = "gesture-home:face-api-key";
let cachedFaceApiKey: string | null = null;

export async function getFaceApiKey(): Promise<string> {
  if (cachedFaceApiKey !== null) return cachedFaceApiKey;
  const stored = await AsyncStorage.getItem(FACE_API_KEY_KEY);
  cachedFaceApiKey = stored || "";
  return cachedFaceApiKey;
}

export async function setFaceApiKey(key: string): Promise<void> {
  const trimmed = key.trim();
  cachedFaceApiKey = trimmed;
  await AsyncStorage.setItem(FACE_API_KEY_KEY, trimmed);
}

/** Kiểm tra Face API có phản hồi được không - KHÔNG biết trước main.py có
 * route gì ngoài /register, nên coi BẤT KỲ phản hồi HTTP nào (kể cả 404)
 * là "máy chủ có tồn tại và mạng thông" - chỉ lỗi mạng/timeout mới coi là
 * thất bại thật sự. */
export async function testFaceApiReachable(url: string): Promise<{ ok: boolean; message: string }> {
  const base = url.trim().replace(/\/+$/, "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(base, { signal: controller.signal });
    return { ok: true, message: "Kết nối được tới địa chỉ này." };
  } catch (e: any) {
    if (e?.name === "AbortError") {
      return { ok: false, message: "Hết thời gian chờ - kiểm tra lại IP/cổng và mạng." };
    }
    return { ok: false, message: "Không kết nối được - kiểm tra lại IP/cổng, main.py đã chạy chưa, và cùng mạng chưa." };
  } finally {
    clearTimeout(timeout);
  }
}

export class ApiError extends Error {
  status: number;
  payload: any;
  constructor(status: number, payload: any) {
    super(payload?.error || `Lỗi máy chủ (${status})`);
    this.status = status;
    this.payload = payload;
  }
}

// Tailscale (đặc biệt lúc chưa thiết lập được đường P2P trực tiếp, phải đi
// qua DERP relay) có độ trễ cao hơn LAN thường - dùng timeout rộng rãi hơn
// để không báo lỗi timeout oan khi mạng chỉ đang hơi chậm.
const REQUEST_TIMEOUT_MS = 20000;

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const base = await getServerUrl();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      signal: controller.signal,
    });
  } catch (e: any) {
    clearTimeout(timeout);
    if (e?.name === "AbortError") {
      throw new ApiError(0, { error: "Hết thời gian chờ kết nối tới máy chủ." });
    }
    throw new ApiError(0, { error: "Không kết nối được máy chủ - kiểm tra địa chỉ IP và mạng." });
  }
  clearTimeout(timeout);

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    // no body / not JSON
  }
  if (!res.ok) throw new ApiError(res.status, payload);
  return payload as T;
}

// ---------------------------------------------------------------- auth ----

export async function apiLogin(username: string, password: string): Promise<User> {
  const res = await request<{ ok: boolean; user: User }>("/api/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  return res.user;
}

export async function apiLogout(): Promise<void> {
  await request("/api/logout", { method: "POST" });
}

export async function apiMe(): Promise<User | null> {
  try {
    const res = await request<{ ok: boolean; user: User }>("/api/me");
    return res.user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

// -------------------------------------------------------------- polling ---

export function getState(): Promise<StateResponse> {
  return request<StateResponse>("/api/state");
}

export function getDevices(siteId?: string | null): Promise<Device[]> {
  const qs = siteId ? `?site=${encodeURIComponent(siteId)}` : "";
  return request<Device[]>(`/api/devices${qs}`);
}

export function getSites(): Promise<Site[]> {
  return request<Site[]>("/api/sites");
}

// Khôi phục (bị xoá nhầm ở 1.1.2) - FireBanner / SensorSection / SensorsScreen cần hàm này
export function getSensors(): Promise<SensorsResponse> {
  return request<SensorsResponse>("/api/sensors");
}

export function getHistory(): Promise<any[]> {
  return request<any[]>("/api/history");
}

// -------------------------------------------------------------- actions ---

export async function toggleDevice(deviceId: string): Promise<Device> {
  return request<Device>(`/api/devices/${encodeURIComponent(deviceId)}/toggle`, { method: "POST" });
}

// ---------------------------------------------------------- té ngã ----
export function getFalls(): Promise<FallAlert[]> {
  return request<FallAlert[]>("/api/falls");
}

/** Ảnh chụp lúc ngã (base64 JPEG) - qua fetch để chắc chắn mang cookie đăng nhập. */
export async function getFallImage(id: number): Promise<string> {
  const res = await request<{ image: string }>(`/api/falls/${id}/image64`);
  return res.image;
}

/** Đã xem -> tắt chuông trên mọi máy. id = "all" để xác nhận tất cả. */
export function ackFall(id: number | "all"): Promise<{ ok: boolean; alerts: FallAlert[] }> {
  return request(`/api/falls/${id}/ack`, { method: "POST" });
}

/** Cửa cuốn mở / đóng bằng khuôn mặt + Like (mới nhất trước) */
export function getDoorEvents(): Promise<DoorEvent[]> {
  return request<DoorEvent[]>("/api/door-events");
}

// Cửa cuốn: open = chạy lên, close = chạy xuống, stop = dừng (POST /api/devices/<id>/door)
export async function doorCommand(deviceId: string, cmd: DoorCmd): Promise<Device> {
  // Lỗi (409) trả {error, reason} -> request() ném ApiError, lý do nằm ở e.payload.reason
  return request<Device>(`/api/devices/${encodeURIComponent(deviceId)}/door`, {
    method: "POST",
    body: JSON.stringify({ cmd }),
  });
}

// ---------------------------------------------------------------------
// Board ESP32 đang "chờ gán" - board đã pair() nhưng chưa khớp mac với
// thiết bị nào (xem app/esp32.py bên Flask).

export function getPendingBoards(): Promise<PendingBoard[]> {
  return request<PendingBoard[]>("/api/esp32/pending");
}

export function assignPendingBoard(key: string, deviceId: string): Promise<{ devices: Device[]; pending: PendingBoard[] }> {
  return request(`/api/esp32/pending/${encodeURIComponent(key)}/assign`, {
    method: "POST",
    body: JSON.stringify({ device_id: deviceId }),
  });
}

export function discardPendingBoard(key: string): Promise<{ pending: PendingBoard[] }> {
  return request(`/api/esp32/pending/${encodeURIComponent(key)}/discard`, { method: "POST" });
}

export interface CreateDeviceInput {
  name: string;
  type: string;
  site_id: string;
  mac?: string | null;
  assigned_user?: string | null;
  conn_type?: "http" | "mqtt";
  mqtt_slot?: string | null;
}

export function createDevice(input: CreateDeviceInput): Promise<{ device_id: string; devices: Device[] }> {
  return request("/api/devices", { method: "POST", body: JSON.stringify(input) });
}

export interface UpdateDeviceInput {
  name?: string;
  type?: string;
  site_id?: string;
  mac?: string | null;
  assigned_user?: string | null;
}

export function updateDevice(deviceId: string, input: UpdateDeviceInput): Promise<{ devices: Device[] }> {
  return request(`/api/devices/${encodeURIComponent(deviceId)}`, { method: "POST", body: JSON.stringify(input) });
}

export function deleteDeviceApi(deviceId: string): Promise<{ devices: Device[] }> {
  return request(`/api/devices/${encodeURIComponent(deviceId)}/delete`, { method: "POST" });
}

export function disconnectDevice(deviceId: string): Promise<{ devices: Device[] }> {
  return request(`/api/devices/${encodeURIComponent(deviceId)}/disconnect`, { method: "POST" });
}

export function getAccounts(): Promise<Account[]> {
  return request<Account[]>("/api/accounts");
}
