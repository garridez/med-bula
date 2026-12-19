/**
 * Junta a voz do médico (microfone, já com o cancelamento de eco do
 * navegador) e a do paciente (o áudio que chega pela chamada) num fluxo só,
 * para a escuta transcrever a teleconsulta inteira. Nada é gravado aqui: o
 * fluxo vai para useEscuta, que segue as mesmas travas do consultório.
 *
 * O áudio remoto precisa estar tocando num elemento de mídia da página para o
 * Chrome entregar o som ao AudioContext (o vídeo da chamada já faz isso).
 */
export function misturarAudio(local: MediaStream | null, remoto: MediaStream | null): { fluxo: MediaStream; fechar: () => void } {
  const Ctx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext
  const ctx = new Ctx()
  const destino = ctx.createMediaStreamDestination()
  for (const s of [local, remoto]) {
    const faixas = s?.getAudioTracks().filter((t) => t.readyState === 'live') ?? []
    if (faixas.length) ctx.createMediaStreamSource(new MediaStream(faixas)).connect(destino)
  }
  void ctx.resume().catch(() => undefined)
  return {
    fluxo: destino.stream,
    fechar: () => {
      void ctx.close().catch(() => undefined)
    },
  }
}
