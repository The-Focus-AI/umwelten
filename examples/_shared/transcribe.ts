export async function transcribeAudio(audioBase64: string, format = "wav") {
  const base = (process.env.MYCEL_URL || "https://mycel.thefocus.ai").replace(
    /\/$/,
    "",
  );
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const apiKey = process.env.MYCEL_API_KEY?.trim();
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await fetch(`${base}/api/audio/transcribe`, {
    method: "POST",
    headers,
    body: JSON.stringify({ audioBase64, format }),
    signal: AbortSignal.timeout(30000),
  });
  return {
    status: response.status,
    payload: await response.json().catch(() => ({})),
  };
}
