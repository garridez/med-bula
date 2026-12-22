import vine from '@vinejs/vine'
import { cpfValido, telefoneValido, cepValido, ufValida, somenteDigitos } from '#utils/documentos'
import { isValidCnpj, normalizarCnpj } from '#utils/cnpj'

/**
 * Campos de documento/contato compartilhados pelos validators.
 *
 * Aceitam o valor com ou sem máscara ("083.899.026-64" ou "08389902664"),
 * validam e gravam normalizado (só dígitos; CNPJ em maiúsculas sem pontuação).
 * Vazio ("" ou só pontuação) vira null. Mensagens em português porque o
 * frontend mostra `errors[0].message` direto para o usuário.
 */

const vazio = (v: unknown) => typeof v === 'string' && v.replace(/[\s.\-/()]/g, '') === ''

const regraCpf = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || vazio(value)) return
  if (!cpfValido(value)) field.report('CPF inválido. Confira os 11 números.', 'cpf', field)
})

const regraTelefone = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || vazio(value)) return
  if (!telefoneValido(value)) {
    field.report('Telefone inválido. Use DDD + número: (31) 99999-9999 ou (31) 3333-4444.', 'telefone', field)
  }
})

const regraCep = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || vazio(value)) return
  if (!cepValido(value)) field.report('CEP inválido. Use 8 números: 00000-000.', 'cep', field)
})

const regraCnpj = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || vazio(value)) return
  if (!isValidCnpj(value)) field.report('CNPJ inválido. Confira os 14 caracteres.', 'cnpj', field)
})

const regraUf = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || value.trim() === '') return
  if (!ufValida(value)) field.report('UF inválida. Use a sigla do estado, por exemplo MG.', 'uf', field)
})

const regraCrm = vine.createRule((value, _opts, field) => {
  if (typeof value !== 'string' || value.trim() === '') return
  const d = somenteDigitos(value)
  if (d.length < 1 || d.length > 8) field.report('CRM inválido. Use só os números do registro.', 'crm', field)
})

const digitosOuNulo = (v: string) => somenteDigitos(v) || null

export const campoCpf = () =>
  vine.string().trim().use(regraCpf()).transform(digitosOuNulo).optional().nullable()

export const campoTelefone = () =>
  vine.string().trim().use(regraTelefone()).transform(digitosOuNulo).optional().nullable()

export const campoCep = () =>
  vine.string().trim().use(regraCep()).transform(digitosOuNulo).optional().nullable()

export const campoCnpj = () =>
  vine
    .string()
    .trim()
    .use(regraCnpj())
    .transform((v) => normalizarCnpj(v) || null)
    .optional()
    .nullable()

export const campoUf = () =>
  vine
    .string()
    .trim()
    .use(regraUf())
    // UF vazia chega como null (o bodyparser troca "" por null) e o transform roda mesmo assim.
    .transform((v) => (typeof v === 'string' ? v.trim().toUpperCase() : '') || null)
    .optional()
    .nullable()

export const campoCrm = () =>
  vine.string().trim().use(regraCrm()).transform(digitosOuNulo).optional().nullable()
