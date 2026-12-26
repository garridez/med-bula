import { DateTime } from 'luxon'
import type Patient from '#models/patient'
import type User from '#models/user'
import type Clinic from '#models/clinic'
import { generoDaUnidade, porExtenso } from '#services/sncr/extenso'

/**
 * Campos de uma receita controlada, já no texto que vai no papel. Os modelos
 * da Anvisa pedem: emitente (nome, conselho/UF, endereço completo, telefone),
 * paciente (nome, CPF, endereço completo) e prescrição (medicamento,
 * concentração, forma farmacêutica, quantidade e posologia).
 */

export interface MedicamentoCatalogo {
  id: string
  title: string | null
  subtitle: string | null
  description: string | null
  unit_singular: string | null
  unit_plural: string | null
  /** Lista da Portaria 344 no catálogo (A1, B1, C1, C5...). */
  list_type?: string | null
  /** Fora do catálogo: concentração e forma impressas como o médico escreveu. */
  manual?: { nome: string; principio: string; concentracao: string; forma: string } | null
}

/** "Semavy (semaglutida)"; quando o nome já é o princípio, só o nome. */
export function nomeDoManual(m: { nome: string; principio: string }): string {
  const nome = m.nome.trim()
  const principio = m.principio.trim()
  const igual = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() ===
    principio.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return igual ? nome : `${nome} (${principio})`
}

/**
 * Esteroide ou peptídeo anabolizante (lista C5). A Lei 9.965/2000 exige na
 * receita o CID e o CPF do prescritor, além do que a RCE já traz.
 */
export function ehAnabolizante(med: MedicamentoCatalogo | null | undefined): boolean {
  return (med?.list_type ?? '').trim().toUpperCase() === 'C5'
}

/** "e23.0" → "E23.0". Devolve null se não tem cara de CID-10. */
export function normalizarCid(cid: string | null | undefined): string | null {
  const c = (cid ?? '').trim().toUpperCase().replace(/\s+/g, '')
  return /^[A-Z][0-9]{2}(\.?[0-9A-Z]{1,2})?$/.test(c) ? c : null
}

export interface CamposEmitente {
  nome: string
  inscricao: string
  endereco: string
  telefone: string
}

export interface CamposPaciente {
  nome: string
  documento: string
  endereco: string
  idade: string | null
  sexo: string | null
}

export interface CamposPrescricao {
  medicamento: string
  concentracao: string
  forma: string
  quantidade: string
  posologia: string
}

// Número + unidade (mg, mcg, g, mL, UI, MUI, U, %, mEq), com "/mL" etc. e
// associações "37,5 mg + 325 mg". A unidade não pode continuar em letra:
// "30 un" não é concentração.
const UNID = '(?:mg|mcg|µg|ug|g|ml|mui|ui|u|%|meq)(?![a-zà-ú])'
const POR = '(?:\\s?\\/\\s?(?:\\d+(?:[.,]\\d+)?\\s?)?(?:ml|g|dose|gota|h|24\\s?h|g\\s?ou\\s?ml)(?![a-zà-ú]))?'
const NUM = '\\d+(?:[.,]\\d+)*'
const RE_CONCENTRACAO = new RegExp(`${NUM}\\s?${UNID}${POR}`, 'gi')

/**
 * "Clonazepam 2 mg" → "2 mg". Associação: todas as doses do princípio ativo
 * ("Tramadol 37,5 mg + Paracetamol 325 mg" → "37,5 mg + 325 mg").
 */
export function concentracaoDe(med: MedicamentoCatalogo): string | null {
  if (med.manual) return med.manual.concentracao.trim() || null
  for (const fonte of [med.description, med.title, med.subtitle]) {
    const achados = (fonte ?? '').match(RE_CONCENTRACAO)
    if (achados?.length) return achados.map((a) => a.replace(/\s+/g, ' ').trim()).join(' + ')
  }
  return null
}

/** "Comprimido revestido • 30 un" → "Comprimido revestido". */
export function formaDe(med: MedicamentoCatalogo): string | null {
  if (med.manual) return med.manual.forma.trim() || null
  const s = (med.subtitle ?? '').split('•')[0].trim()
  return s || null
}

const UNIDADE_POR_USO: Record<string, [string, string]> = {
  comprimidos: ['comprimido', 'comprimidos'],
  embalagens: ['embalagem', 'embalagens'],
}

/**
 * "30 (trinta) comprimidos". Em "unidades", usa a unidade do catálogo
 * (frasco, ampola, caneta...) quando houver.
 */
export function quantidadeTexto(
  qtd: number,
  usageType: string | null | undefined,
  med: MedicamentoCatalogo | null
): string | null {
  if (!Number.isInteger(qtd) || qtd <= 0) return null
  let par = UNIDADE_POR_USO[usageType ?? '']
  if (!par && usageType === 'unidades') {
    const s = (med?.unit_singular ?? '').trim()
    const p = (med?.unit_plural ?? '').trim()
    par = s ? [s, p || `${s}s`] : ['unidade', 'unidades']
  }
  if (!par) return null
  const unidade = qtd === 1 ? par[0] : par[1]
  return `${qtd} (${porExtenso(qtd, generoDaUnidade(par[0]))}) ${unidade}`
}

function juntar(...partes: Array<string | null | undefined>): string {
  return partes.map((p) => (p ?? '').trim()).filter(Boolean).join(', ')
}

export function enderecoPaciente(p: Patient): string | null {
  const cidadeUf = [p.city?.trim(), p.state?.trim()].filter(Boolean).join('/')
  if (!p.address?.trim() || !cidadeUf) return null
  return juntar(p.address, cidadeUf, p.zipcode ? `CEP ${p.zipcode}` : null)
}

export function camposEmitente(doctor: User, clinic: Clinic): CamposEmitente | null {
  const endereco = (doctor.address || clinic.address || '').trim()
  const telefone = (doctor.phone || clinic.phone || '').trim()
  if (!doctor.crm || !doctor.crmUf || !endereco || !telefone) return null
  return {
    nome: doctor.fullName,
    inscricao: `CRM ${doctor.crm.trim()}/${doctor.crmUf.trim().toUpperCase()}`,
    endereco,
    telefone,
  }
}

function idadeDe(p: Patient): string | null {
  const nasc = p.birthDate ? DateTime.fromISO(p.birthDate.toString()) : null
  if (!nasc?.isValid) return null
  const anos = Math.floor(DateTime.now().diff(nasc, 'years').years)
  return anos >= 1 ? `${anos} anos` : `${Math.floor(DateTime.now().diff(nasc, 'months').months)} meses`
}

const SEXO: Record<string, string> = { M: 'Masculino', F: 'Feminino', O: 'Outro' }

export function formatarCpf(cpf: string | null | undefined): string {
  const d = (cpf ?? '').replace(/\D+/g, '')
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : (cpf ?? '').trim()
}

export function camposPaciente(p: Patient): CamposPaciente {
  return {
    nome: p.fullName,
    documento: formatarCpf(p.cpf),
    endereco: enderecoPaciente(p) ?? '',
    idade: idadeDe(p),
    sexo: p.gender ? (SEXO[p.gender] ?? null) : null,
  }
}
