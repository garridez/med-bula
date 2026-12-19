/**
 * Fotos do paciente: confere o tipo pelos primeiros bytes (não pelo nome nem
 * pelo que o navegador diz) e tira os metadados antes de guardar (local,
 * aparelho, data). Sem biblioteca de imagem: só corta os blocos de metadado
 * do arquivo, a imagem em si não é reprocessada.
 *
 *   JPEG: remove os segmentos APP1..APP15 (EXIF, XMP, ICC, fabricante) e COM.
 *   PNG:  remove os chunks tEXt, zTXt, iTXt, eXIf e tIME.
 *   WebP: remove os chunks EXIF e XMP e limpa os bits deles no VP8X.
 */

export type MimeFoto = 'image/jpeg' | 'image/png' | 'image/webp'

export function tipoDaFoto(b: Buffer): MimeFoto | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

export const EXTENSAO: Record<MimeFoto, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

class FotoInvalida extends Error {}
export { FotoInvalida }

function jpegSemMetadados(b: Buffer): Buffer {
  const partes: Buffer[] = [b.subarray(0, 2)]
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) throw new FotoInvalida('JPEG corrompido')
    const marca = b[i + 1]
    // Início dos dados da imagem: o resto vai inteiro.
    if (marca === 0xda) {
      partes.push(b.subarray(i))
      return Buffer.concat(partes)
    }
    if (marca === 0xd8 || marca === 0x01 || (marca >= 0xd0 && marca <= 0xd7)) {
      partes.push(b.subarray(i, i + 2))
      i += 2
      continue
    }
    if (i + 4 > b.length) throw new FotoInvalida('JPEG corrompido')
    const tamanho = b.readUInt16BE(i + 2)
    const fim = i + 2 + tamanho
    if (fim > b.length) throw new FotoInvalida('JPEG corrompido')
    const metadado = (marca >= 0xe1 && marca <= 0xef) || marca === 0xfe
    if (!metadado) partes.push(b.subarray(i, fim))
    i = fim
  }
  throw new FotoInvalida('JPEG sem imagem')
}

function pngSemMetadados(b: Buffer): Buffer {
  const partes: Buffer[] = [b.subarray(0, 8)]
  let i = 8
  const fora = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'])
  while (i + 12 <= b.length) {
    const tamanho = b.readUInt32BE(i)
    const tipo = b.toString('latin1', i + 4, i + 8)
    const fim = i + 12 + tamanho
    if (fim > b.length) throw new FotoInvalida('PNG corrompido')
    if (!fora.has(tipo)) partes.push(b.subarray(i, fim))
    i = fim
    if (tipo === 'IEND') return Buffer.concat(partes)
  }
  throw new FotoInvalida('PNG sem fim')
}

function webpSemMetadados(b: Buffer): Buffer {
  const partes: Buffer[] = []
  let i = 12
  while (i + 8 <= b.length) {
    const tipo = b.toString('latin1', i, i + 4)
    const tamanho = b.readUInt32LE(i + 4)
    const fim = i + 8 + tamanho + (tamanho % 2)
    if (i + 8 + tamanho > b.length) throw new FotoInvalida('WebP corrompido')
    if (tipo === 'EXIF' || tipo === 'XMP ') {
      i = fim
      continue
    }
    let chunk = b.subarray(i, Math.min(fim, b.length))
    if (tipo === 'VP8X') {
      chunk = Buffer.from(chunk)
      // bits de EXIF (0x08) e XMP (0x04) nas flags
      chunk[8] = chunk[8] & ~0x0c
    }
    partes.push(chunk)
    i = fim
  }
  const corpo = Buffer.concat(partes)
  const cab = Buffer.alloc(12)
  cab.write('RIFF', 0, 'latin1')
  cab.writeUInt32LE(corpo.length + 4, 4)
  cab.write('WEBP', 8, 'latin1')
  return Buffer.concat([cab, corpo])
}

/** Foto pronta para guardar, ou FotoInvalida. */
export function prepararFoto(b: Buffer): { mime: MimeFoto; dados: Buffer } {
  const mime = tipoDaFoto(b)
  if (!mime) throw new FotoInvalida('Envie foto em JPG, PNG ou WebP.')
  const dados = mime === 'image/jpeg' ? jpegSemMetadados(b) : mime === 'image/png' ? pngSemMetadados(b) : webpSemMetadados(b)
  return { mime, dados }
}

/** Largura e altura lidas do cabeçalho (null se não achar). Só para a tela. */
export function dimensoes(b: Buffer, mime: MimeFoto): { largura: number; altura: number } | null {
  try {
    if (mime === 'image/png') return { largura: b.readUInt32BE(16), altura: b.readUInt32BE(20) }
    if (mime === 'image/jpeg') {
      let i = 2
      while (i + 9 < b.length && b[i] === 0xff) {
        const m = b[i + 1]
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { altura: b.readUInt16BE(i + 5), largura: b.readUInt16BE(i + 7) }
        }
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7)) {
          i += 2
          continue
        }
        i += 2 + b.readUInt16BE(i + 2)
      }
      return null
    }
    const tipo = b.toString('latin1', 12, 16)
    if (tipo === 'VP8X') return { largura: 1 + b.readUIntLE(24, 3), altura: 1 + b.readUIntLE(27, 3) }
    if (tipo === 'VP8 ') return { largura: b.readUInt16LE(26) & 0x3fff, altura: b.readUInt16LE(28) & 0x3fff }
    if (tipo === 'VP8L') {
      const v = b.readUInt32LE(21)
      return { largura: 1 + (v & 0x3fff), altura: 1 + ((v >> 14) & 0x3fff) }
    }
  } catch {
    return null
  }
  return null
}
