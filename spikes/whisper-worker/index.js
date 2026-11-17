// POST raw audio bytes to /?model=turbo|base ; returns transcript + timing.
function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export default {
  async fetch(req, env) {
    if (req.method !== "POST") return new Response("POST audio", { status: 405 });
    const model = new URL(req.url).searchParams.get("model") ?? "turbo";
    const bytes = new Uint8Array(await req.arrayBuffer());
    const t0 = Date.now();
    try {
      const out =
        model === "base"
          ? await env.AI.run("@cf/openai/whisper", { audio: [...bytes] })
          : await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: toBase64(bytes), language: "bn" });
      return Response.json({
        model,
        ms: Date.now() - t0,
        text: out.text,
        info: out.transcription_info,
        words: out.word_count,
      });
    } catch (e) {
      return Response.json({ model, ms: Date.now() - t0, error: String(e) }, { status: 500 });
    }
  },
};
