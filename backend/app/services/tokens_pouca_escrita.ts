import { AccessToken, DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import type { Secret } from '@adonisjs/core/helpers'

/**
 * Igual ao provedor de tokens do Adonis, com uma diferença: o original grava
 * `last_used_at` em TODA requisição autenticada. A tela do médico chama a API
 * várias vezes por segundo (áudio da escuta ao vivo a cada ~350 ms, recados da
 * sala, ofertas), e cada chamada virava uma escrita no banco. Aqui o campo só
 * é gravado se a última marca tiver mais de 60 s, e só depois de o segredo
 * conferir (o original grava antes de conferir).
 */
export class TokensComPoucaEscrita<M extends LucidModel> extends DbAccessTokensProvider<M> {
  static forModel<M extends LucidModel>(model: any, options: any = {}) {
    return new TokensComPoucaEscrita<M>({ tokenableModel: model, ...options })
  }

  async verify(tokenValue: Secret<string>) {
    const decodificado = AccessToken.decode(this.prefix, tokenValue.release())
    if (!decodificado) return null
    const db = await this.getDb()
    const linha = await db.query().from(this.table).where({ id: decodificado.identifier, type: this.type }).limit(1).first()
    if (!linha) return null
    const token = this.dbRowToAccessToken(linha)
    if (!token.verify(decodificado.secret) || token.isExpired()) return null
    const ultimo = linha.last_used_at ? new Date(linha.last_used_at).getTime() : 0
    if (Date.now() - ultimo > 60_000) {
      const agora = new Date()
      await db.from(this.table).where({ id: linha.id, type: linha.type }).update({ last_used_at: agora })
      token.lastUsedAt = agora
    }
    return token
  }
}
