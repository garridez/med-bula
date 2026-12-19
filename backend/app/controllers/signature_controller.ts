import { DateTime } from 'luxon'
import QRCode from 'qrcode'
import vine from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import SignatureSession from '#models/signature_session'
import Document from '#models/document'
import signatureRegistry from '#services/signature/registry'
import { assinarDocumento, motivoParaNaoAssinar } from '#services/signature/assinar'
import * as autorizacao from '#services/signature/autorizacao'

const createSessionValidator = vine.compile(
  vine.object({
    provider: vine.string().trim(),
    cpf: vine.string().trim().optional().nullable(),
    documentIds: vine.array(vine.string().trim().uuid()).minLength(1).maxLength(50),
    // "Manter a assinatura ativa hoje": guarda a aprovação para as próximas.
    manter: vine.boolean().optional(),
  })
)

const assinarValidator = vine.compile(
  vine.object({
    documentIds: vine.array(vine.string().trim().uuid()).minLength(1).maxLength(50),
  })
)

export default class SignatureController {
  /**
   * GET /api/signature/providers
   * Lista provedores disponíveis pro combo "Assinar com"
   */
  async providers() {
    return {
      data: signatureRegistry.list().map((p) => ({
        id: p.info.id,
        name: p.info.name,
        type: p.info.type,
        available: p.info.available,
      })),
    }
  }

  /**
   * POST /api/signature/sessions
   * Cria sessão de assinatura, gera authorize URL + QR code.
   */
  async createSession({ request, auth, response }: HttpContext) {
    const data = await request.validateUsing(createSessionValidator)
    const user = auth.getUserOrFail()

    const provider = signatureRegistry.get(data.provider)
    if (!provider) {
      return response.badRequest({ error: `Provedor '${data.provider}' não disponível` })
    }

    // Verifica que todos os documentos existem na clínica e têm hash gerado
    const docs = await Document.query()
      .whereIn('id', data.documentIds)
      .where('clinic_id', user.clinicId!)
    if (docs.length !== data.documentIds.length) {
      return response.badRequest({ error: 'Um ou mais documentos não encontrados' })
    }
    for (const d of docs) {
      const recusa = motivoParaNaoAssinar(d, user.id)
      if (recusa) return response.status(recusa.status).send({ error: recusa.error, code: recusa.code })
    }

    // Manter a assinatura ativa: só o próprio médico, no login dele. Quem
    // entrou pelo "Personificar" do suporte assina com QR code a cada vez.
    const tokenDeAcesso = (auth.user as any)?.currentAccessToken
    const manter = data.manter === true
    if (manter && autorizacao.ehPersonificacao(tokenDeAcesso)) {
      return response.forbidden({
        error: 'Em acesso do suporte a assinatura não fica ativa. Assine com o QR code.',
        code: 'PERSONIFICACAO',
      })
    }

    // Monta URL de autorização (PKCE)
    let authResult: { authorizeUrl: string; codeVerifier: string; state: string }
    try {
      authResult = provider.buildAuthorization({
        // login_hint = CPF do médico. Vidaas amarra a autenticação a esse CPF
        // e só aceita certificados desse titular. Garante que outro médico não
        // assine usando a sessão errada por engano.
        cpf: data.cpf ?? user.cpf,
        scope: 'signature_session',
        documentHashes: docs.map((d) => d.pdfUnsignedSha256!),
        lifetime: manter ? autorizacao.prazoPedido() : undefined,
      })
    } catch (e: any) {
      return response.badRequest({ error: e?.message ?? 'Erro ao iniciar autorização' })
    }
    const { authorizeUrl, codeVerifier, state } = authResult

    // Persiste sessão. O state UUID gerado dentro do provider é usado como
    // PK da sessão, assim o callback consegue achar pelo state que volta na URL.
    const session = await SignatureSession.create({
      id: state,
      userId: user.id,
      provider: provider.info.id,
      codeVerifier,
      cpf: data.cpf ?? user.cpf ?? null,
      documentIds: data.documentIds,
      status: 'pending',
      manter,
      loginTokenId: tokenDeAcesso ? Number(tokenDeAcesso.identifier) : null,
      ip: request.ip(),
      userAgent: request.header('user-agent') ?? null,
      expiresAt: DateTime.now().plus({ minutes: 10 }),
    } as any)

    // Gera QR code (data URL) apontando pra authorizeUrl
    const qrDataUrl = await QRCode.toDataURL(authorizeUrl, {
      margin: 1,
      width: 320,
      color: { dark: '#1f2937', light: '#ffffff' },
    })

    return response.created({
      data: {
        sessionId: session.id,
        authorizeUrl,
        qrDataUrl,
        provider: { id: provider.info.id, name: provider.info.name },
        expiresAt: session.expiresAt,
        manter,
      },
    })
  }

  /**
   * GET /api/signature/authorization
   * A assinatura do dia deste login: se está ativa e até quando. Nunca o token.
   */
  async authorization({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    return { data: await autorizacao.resumo(user.id, (auth.user as any)?.currentAccessToken) }
  }

  /**
   * DELETE /api/signature/authorization
   * "Encerrar assinatura": apaga o token guardado. A próxima pede o QR code.
   */
  async endAuthorization({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    await autorizacao.encerrar(user.id, 'medico')
    return { data: await autorizacao.resumo(user.id, (auth.user as any)?.currentAccessToken) }
  }

  /**
   * POST /api/signature/sign
   * Assina com a assinatura do dia, sem QR code. Devolve o que assinou e o que
   * ainda precisa do QR code (notificação de receita, ou assinatura encerrada).
   */
  async sign({ request, auth, response }: HttpContext) {
    const data = await request.validateUsing(assinarValidator)
    const user = auth.getUserOrFail()
    const tokenDeAcesso = (auth.user as any)?.currentAccessToken

    if (autorizacao.ehPersonificacao(tokenDeAcesso)) {
      return response.forbidden({
        error: 'Em acesso do suporte não se assina pela assinatura do dia.',
        code: 'PERSONIFICACAO',
      })
    }

    const ids = [...new Set(data.documentIds)]
    const docs = await Document.query().whereIn('id', ids).where('clinic_id', user.clinicId!)
    if (docs.length !== ids.length) {
      return response.badRequest({ error: 'Um ou mais documentos não encontrados' })
    }
    for (const d of docs) {
      const recusa = motivoParaNaoAssinar(d, user.id)
      if (recusa) return response.status(recusa.status).send({ error: recusa.error, code: recusa.code })
    }

    const ativa = await autorizacao.ativa(user.id, Number(tokenDeAcesso?.identifier))
    if (!ativa) {
      return response.conflict({
        error: 'A assinatura do dia não está mais ativa. Aprove de novo no aplicativo.',
        code: 'SESSAO_ENCERRADA',
      })
    }
    const provider = signatureRegistry.get(ativa.provider)
    if (!provider) {
      return response.conflict({ error: 'Assinatura digital indisponível.', code: 'SESSAO_ENCERRADA' })
    }

    const assinados: string[] = []
    const pendentes: string[] = []
    const falhas: { id: string; error: string }[] = []
    let motivoPendente: 'exige_aprovacao' | 'sessao_encerrada' | null = null
    let encerrada = false

    // Na ordem em que a tela pediu.
    const porId = new Map(docs.map((d) => [d.id, d]))
    for (const id of ids) {
      const d = porId.get(id)!
      if (encerrada) {
        pendentes.push(id)
        continue
      }
      if (autorizacao.exigeAprovacaoNoAplicativo(d.sncrTipo)) {
        pendentes.push(id)
        motivoPendente = motivoPendente ?? 'exige_aprovacao'
        continue
      }
      try {
        const r = await assinarDocumento({
          documentId: id,
          provider,
          userId: user.id,
          modo: 'sessao',
          authorizationId: ativa.id,
          ip: request.ip(),
          userAgent: request.header('user-agent') ?? null,
        })
        if (r === 'assinado') assinados.push(id)
        else if (r === 'sessao_encerrada') {
          encerrada = true
          motivoPendente = 'sessao_encerrada'
          pendentes.push(id)
        } else {
          falhas.push({ id, error: 'Este documento não está mais aguardando assinatura.' })
        }
      } catch (e: any) {
        if (provider.tokenRecusado(e)) {
          await autorizacao.encerrarPorRecusa(ativa.id)
          encerrada = true
          motivoPendente = 'sessao_encerrada'
          pendentes.push(id)
        } else {
          console.error('[signature] falha ao assinar pela assinatura do dia', e?.message)
          falhas.push({ id, error: 'O certificado não respondeu. Tente de novo.' })
        }
      }
    }

    return {
      data: { assinados, pendentes, falhas, motivoPendente },
      autorizacao: await autorizacao.resumo(user.id, tokenDeAcesso),
    }
  }

  /**
   * GET /api/signature/sessions/:id
   * Polling, frontend chama de 2 em 2s pra ver se o médico já autenticou.
   */
  async getSession({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const session = await SignatureSession.query()
      .where('id', params.id)
      .where('user_id', user.id)
      .first()
    if (!session) return response.notFound({ error: 'Sessão não encontrada' })

    // Auto-expira se passou do prazo
    if (session.status === 'pending' && DateTime.now() > session.expiresAt) {
      session.status = 'expired'
      await session.save()
    }

    return {
      data: {
        id: session.id,
        status: session.status,
        provider: session.provider,
        documentIds: session.documentIds,
        error: session.error,
        expiresAt: session.expiresAt,
      },
    }
  }

  /**
   * GET /api/signature/callback?code=...&state=...
   *
   * Chamado pelo browser do celular do médico após autenticar no Vidaas.
   * Esse endpoint é PÚBLICO (não tem auth middleware), por isso a única
   * forma de garantir é o `state` UUID + tempo de expiração curto.
   *
   * Faz a troca code→token, salva, e devolve uma página de sucesso.
   */
  async callback({ request, response }: HttpContext) {
    const code = request.input('code') as string | undefined
    const state = request.input('state') as string | undefined
    const errorParam = request.input('error') as string | undefined

    if (errorParam) {
      return this.callbackHtml(
        response,
        `Autenticação cancelada: ${errorParam}`,
        false
      )
    }
    if (!code || !state) {
      return this.callbackHtml(response, 'Parâmetros ausentes (code/state)', false)
    }

    const session = await SignatureSession.find(state)
    if (!session) {
      return this.callbackHtml(response, 'Sessão de assinatura não encontrada', false)
    }
    if (session.status !== 'pending') {
      return this.callbackHtml(
        response,
        `Sessão já está no estado: ${session.status}`,
        false
      )
    }
    if (DateTime.now() > session.expiresAt) {
      session.status = 'expired'
      await session.save()
      return this.callbackHtml(response, 'Sessão expirada', false)
    }

    const provider = signatureRegistry.get(session.provider)
    if (!provider) {
      session.status = 'failed'
      session.error = `Provider ${session.provider} não disponível`
      await session.save()
      return this.callbackHtml(response, session.error, false)
    }

    try {
      const { accessToken, expiresIn } = await provider.exchangeCode({
        code,
        codeVerifier: session.codeVerifier,
      })
      session.accessToken = accessToken
      session.status = 'authenticated'
      await session.save()

      // "Manter a assinatura ativa hoje": guarda o token cifrado. Se não der
      // para guardar, a assinatura deste pedido segue normalmente.
      let autorizacaoId: string | null = null
      let mantida: DateTime | null = null
      if (session.manter && session.loginTokenId) {
        try {
          const aberta = await autorizacao.abrir({
            userId: session.userId,
            provider: session.provider,
            accessToken,
            expiresIn,
            loginTokenId: session.loginTokenId,
            ip: session.ip,
            userAgent: session.userAgent,
          })
          autorizacaoId = aberta?.id ?? null
          mantida = aberta?.expiraEm ?? null
        } catch (e: any) {
          console.error('[signature] não foi possível manter a assinatura ativa', e?.message)
        }
      }

      // Dispara assinatura em background, frontend (no desktop) vai ver
      // o status mudar pra 'signing' → 'signed' via polling.
      this.executeSignatureAsync(session.id, autorizacaoId).catch((e) => {
        console.error('[signature] async signing failed', e?.message)
      })

      return this.callbackHtml(
        response,
        mantida
          ? `Autenticação concluída. A assinatura fica ativa até ${mantida
              .setZone(autorizacao.FUSO)
              .toFormat('HH:mm')}.`
          : 'Autenticação concluída. A assinatura está em andamento no med.bula.',
        true
      )
    } catch (e: any) {
      session.status = 'failed'
      session.error = e?.response?.data
        ? JSON.stringify(e.response.data).slice(0, 500)
        : e?.message ?? 'erro desconhecido'
      await session.save()
      return this.callbackHtml(
        response,
        `Falha na autenticação: ${session.error}`,
        false
      )
    }
  }

  /**
   * Executa a assinatura de cada documento em background.
   * Lê o token salvo na sessão, gera/recupera o PDF, manda pro provider,
   * salva o resultado.
   */
  private async executeSignatureAsync(sessionId: string, autorizacaoId: string | null = null) {
    const session = await SignatureSession.find(sessionId)
    if (!session || session.status !== 'authenticated' || !session.accessToken) return

    session.status = 'signing'
    await session.save()

    const provider = signatureRegistry.getOrThrow(session.provider)

    try {
      for (const docId of session.documentIds) {
        // Documento cancelado ou já assinado nesse meio tempo é pulado.
        await assinarDocumento({
          documentId: docId,
          provider,
          userId: session.userId,
          modo: 'qr',
          accessToken: session.accessToken,
          authorizationId: autorizacaoId,
          signatureSessionId: session.id,
          ip: session.ip,
          userAgent: session.userAgent,
        })
      }

      session.status = 'signed'
      session.accessToken = null
      await session.save()
    } catch (e: any) {
      session.status = 'failed'
      session.error =
        e?.response?.data
          ? JSON.stringify(e.response.data).slice(0, 500)
          : e?.message ?? 'erro desconhecido'
      session.accessToken = null
      await session.save()
    }
  }

  private callbackHtml(response: any, message: string, success: boolean) {
    response.header('Content-Type', 'text/html; charset=utf-8')
    // A página do VIDaaS roda num iframe do modal de assinatura e, aprovada,
    // volta para cá dentro dele. O Cloudflare põe X-Frame-Options: SAMEORIGIN
    // em toda a zona, e med.bula.com.br não é a mesma origem que
    // api-med.bula.com.br: sem isto o quadro mostraria "recusou a conexão".
    // Com frame-ancestors, o navegador ignora o X-Frame-Options.
    const origens = env
      .get('FRONTEND_URL', 'http://localhost:3000')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter((s) => /^https?:\/\/[^\s;,'"]+$/.test(s))
    response.header('Content-Security-Policy', `frame-ancestors 'self' ${origens.join(' ')}`.trim())
    const voltar = origens.find((o) => o.startsWith('https://')) ?? origens[0] ?? '/'
    return response.send(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Assinatura · med.bula</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
           margin: 0; min-height: 100vh; display: flex; align-items: center;
           justify-content: center; background: #fafafa; color: #1f2937; padding: 20px; }
    .card { max-width: 360px; text-align: center; padding: 40px 28px;
            background: white; border-radius: 16px;
            box-shadow: 0 4px 24px rgba(0,0,0,0.06); }
    .icon { width: 64px; height: 64px; border-radius: 50%; margin: 0 auto 16px;
            display: flex; align-items: center; justify-content: center;
            background: ${success ? '#dcfce7' : '#fee2e2'}; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #6b7280; line-height: 1.5; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="${success ? '#16a34a' : '#dc2626'}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        ${success ? '<path d="M5 13l4 4L19 7" />' : '<path d="M6 18L18 6M6 6l12 12" />'}
      </svg>
    </div>
    <h1>${success ? 'Tudo certo!' : 'Algo deu errado'}</h1>
    <p>${message}</p>
    <a id="volta" href="${voltar}" style="display:none;margin-top:20px;padding:12px 20px;border-radius:12px;background:#dc2626;color:#fff;text-decoration:none;font-size:14px;font-weight:600">Voltar ao med.bula</a>
  </div>
  <script>
    // Dentro do quadro do modal: nada a fazer, o modal segue sozinho.
    // Em aba própria (Safari do iPhone): fecha a aba e o médico volta ao
    // med.bula, onde a assinatura termina. Se o navegador não deixar
    // fechar, fica o botão.
    (function () {
      if (window.top !== window) return;
      document.getElementById('volta').style.display = 'inline-block';
      ${success ? "setTimeout(function () { try { window.close(); } catch (e) {} }, 1200);" : ''}
    })();
  </script>
</body>
</html>`)
  }
}
