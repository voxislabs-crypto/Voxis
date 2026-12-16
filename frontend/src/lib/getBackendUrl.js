let cachedBackendUrl = null;

export async function getBackendUrl() {
  // Check global injected by backend first
  if (window.__VOXIS_BACKEND_URL__) {
    return window.__VOXIS_BACKEND_URL__;
  }

  if (cachedBackendUrl) {
    return cachedBackendUrl;
  }

  try {
    const res = await fetch("/ports.json");
    if (!res.ok) {
      throw new Error("Cannot find backend port config");
    }

    const data = await res.json();
    cachedBackendUrl = `http://127.0.0.1:${data.backend}`;
    return cachedBackendUrl;
  } catch (error) {
    console.error("[getBackendUrl] Failed to fetch port config:", error);
    // Fallback to default port. Use IPv4 so this does not also match a
    // stray listener on ::1.
    return "http://127.0.0.1:3101";
  }
}

export function clearBackendUrlCache() {
  cachedBackendUrl = null;
}
