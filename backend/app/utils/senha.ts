import { randomInt } from 'node:crypto'

/** Sem 0/O, 1/l/I: a senha temporária é lida e digitada por gente. */
const ALFABETO = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** 12 caracteres em três blocos (xxxx-xxxx-xxxx), cerca de 68 bits. */
export function gerarSenhaTemporaria(): string {
  const blocos: string[] = []
  for (let b = 0; b < 3; b++) {
    let s = ''
    for (let i = 0; i < 4; i++) s += ALFABETO[randomInt(ALFABETO.length)]
    blocos.push(s)
  }
  return blocos.join('-')
}
