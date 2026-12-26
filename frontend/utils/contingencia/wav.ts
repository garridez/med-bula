/**
 * Áudio gravado pelo navegador (webm/opus, mp4, ogg) em WAV PCM 16 bits,
 * mono, 16 kHz: o formato que a transcrição do med.bula Local aceita. Tudo
 * na memória (WebAudio), sem ffmpeg e sem gravar nada.
 */
export async function paraWav16k(audio: Blob | ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = audio instanceof Blob ? await audio.arrayBuffer() : audio
  const Ctx: typeof OfflineAudioContext = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext
  // decodeAudioData já reamostra para a taxa do contexto.
  const ctx = new Ctx(1, 16000, 16000)
  const buf = await ctx.decodeAudioData(bytes.slice(0))
  const n = buf.length
  const mono = new Float32Array(n)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const canal = buf.getChannelData(c)
    for (let i = 0; i < n; i++) mono[i] += canal[i] / buf.numberOfChannels
  }
  const saida = new ArrayBuffer(44 + n * 2)
  const v = new DataView(saida)
  const texto = (pos: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i))
  }
  texto(0, 'RIFF')
  v.setUint32(4, 36 + n * 2, true)
  texto(8, 'WAVE')
  texto(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, 16000, true)
  v.setUint32(28, 32000, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  texto(36, 'data')
  v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return saida
}
