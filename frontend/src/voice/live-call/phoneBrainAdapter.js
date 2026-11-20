// Compatibility seam for live-call turns. This adapter preserves the existing
// /voice-turn contract while isolating brain HTTP and temporary audio retrieval
// from ChatWindow. It does not alter chat orchestration or expressive TTS.
export function createPhoneBrainAdapter({
  authFetch,
  getPersonalityId,
  onUserTurn,
} = {}) {
  if (typeof authFetch !== "function") {
    throw new TypeError("phone brain adapter requires authFetch.");
  }

  return async function executeVoiceTurn({ transcript, messages: turnMessages } = {}) {
    const spoken = String(transcript || "").trim();
    const personalityId = getPersonalityId?.();

    if (spoken) {
      onUserTurn?.({ personalityId, userText: spoken });
    }

    const response = await authFetch("/voice-turn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ personalityId, transcript, messages: turnMessages }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || "Voice turn failed.");
    }

    if (payload.audioUrl) {
      const audioResponse = await authFetch(payload.audioUrl);
      if (!audioResponse.ok) {
        throw new Error("Voice audio could not be retrieved.");
      }
      const audioBlob = await audioResponse.blob();
      payload.audioUrl = URL.createObjectURL(audioBlob);
    }
    return payload;
  };
}
