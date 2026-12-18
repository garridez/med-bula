/**
 * Especialidades médicas reconhecidas no Brasil: Lista A da Portaria CME
 * aprovada pela Resolução CFM 2.472/2026 (55 especialidades, a mesma relação
 * da Resolução 2.380/2024). Áreas de atuação ficam de fora de propósito.
 *
 * O código é estável (vai para users.especialidades e para os modelos de
 * prontuário). Se o CFM mudar a relação, acrescente aqui; não renomeie código.
 */
export interface EspecialidadeCfm {
  codigo: string
  nome: string
}

const NOMES = [
  'Acupuntura',
  'Alergia e Imunologia',
  'Anestesiologia',
  'Angiologia',
  'Cardiologia',
  'Cirurgia Cardiovascular',
  'Cirurgia da Mão',
  'Cirurgia de Cabeça e Pescoço',
  'Cirurgia do Aparelho Digestivo',
  'Cirurgia Geral',
  'Cirurgia Oncológica',
  'Cirurgia Pediátrica',
  'Cirurgia Plástica',
  'Cirurgia Torácica',
  'Cirurgia Vascular',
  'Clínica Médica',
  'Coloproctologia',
  'Dermatologia',
  'Endocrinologia e Metabologia',
  'Endoscopia',
  'Gastroenterologia',
  'Genética Médica',
  'Geriatria',
  'Ginecologia e Obstetrícia',
  'Hematologia e Hemoterapia',
  'Homeopatia',
  'Infectologia',
  'Mastologia',
  'Medicina de Emergência',
  'Medicina de Família e Comunidade',
  'Medicina do Trabalho',
  'Medicina de Tráfego',
  'Medicina Esportiva',
  'Medicina Física e Reabilitação',
  'Medicina Intensiva',
  'Medicina Legal e Perícia Médica',
  'Medicina Nuclear',
  'Medicina Preventiva e Social',
  'Nefrologia',
  'Neurocirurgia',
  'Neurologia',
  'Nutrologia',
  'Oftalmologia',
  'Oncologia Clínica',
  'Ortopedia e Traumatologia',
  'Otorrinolaringologia',
  'Patologia',
  'Patologia Clínica/Medicina Laboratorial',
  'Pediatria',
  'Pneumologia',
  'Psiquiatria',
  'Radiologia e Diagnóstico por Imagem',
  'Radioterapia',
  'Reumatologia',
  'Urologia',
] as const

export function semAcento(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

const codigoDe = (nome: string) =>
  semAcento(nome)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')

export const ESPECIALIDADES_CFM: EspecialidadeCfm[] = NOMES.map((nome) => ({
  codigo: codigoDe(nome),
  nome,
}))

const POR_CODIGO = new Map(ESPECIALIDADES_CFM.map((e) => [e.codigo, e]))

export function especialidadePorCodigo(codigo: string): EspecialidadeCfm | null {
  return POR_CODIGO.get(codigo) ?? null
}

/** Como o médico costuma escrever, quando difere do nome oficial. */
const APELIDOS: Record<string, string> = {
  ginecologia: 'ginecologia_e_obstetricia',
  obstetricia: 'ginecologia_e_obstetricia',
  'ginecologista e obstetra': 'ginecologia_e_obstetricia',
  ortopedia: 'ortopedia_e_traumatologia',
  endocrinologia: 'endocrinologia_e_metabologia',
  hematologia: 'hematologia_e_hemoterapia',
  radiologia: 'radiologia_e_diagnostico_por_imagem',
  'medicina de familia': 'medicina_de_familia_e_comunidade',
  'medicina da familia': 'medicina_de_familia_e_comunidade',
  'medicina da familia e comunidade': 'medicina_de_familia_e_comunidade',
  'alergia e imunologia clinica': 'alergia_e_imunologia',
  'medicina legal': 'medicina_legal_e_pericia_medica',
  oncologia: 'oncologia_clinica',
  'patologia clinica': 'patologia_clinica_medicina_laboratorial',
  'medicina do esporte': 'medicina_esportiva',
  fisiatria: 'medicina_fisica_e_reabilitacao',
  'terapia intensiva': 'medicina_intensiva',
  proctologia: 'coloproctologia',
}

const GENERALISTA = new Set(['generalista', 'clinico geral', 'clinica geral', 'medico generalista', 'medica generalista'])

/**
 * Lê o texto livre antigo (users.specialty) e devolve o que dá para afirmar.
 * Na dúvida devolve null: quem escolhe é o médico, na tela.
 */
export function lerEspecialidadeLivre(
  texto: string | null | undefined
): { codigo: string } | { generalista: true } | null {
  const t = semAcento(String(texto ?? '')).replace(/\s+/g, ' ').trim()
  if (!t) return null
  if (GENERALISTA.has(t)) return { generalista: true }
  const direto = ESPECIALIDADES_CFM.find((e) => semAcento(e.nome) === t)
  if (direto) return { codigo: direto.codigo }
  if (APELIDOS[t]) return { codigo: APELIDOS[t] }
  return null
}

export interface EspecialidadeDoMedico {
  codigo: string
  rqe: string | null
  principal: boolean
}

/** Nome da especialidade principal, "Generalista" ou null (ainda não informou). */
export function especialidadePrincipal(user: {
  especialidades?: EspecialidadeDoMedico[] | null
  generalista?: boolean | null
  specialty?: string | null
}): { codigo: string | null; nome: string | null; outras: string[] } {
  const lista = Array.isArray(user.especialidades) ? user.especialidades : []
  if (lista.length) {
    const p = lista.find((e) => e.principal) ?? lista[0]
    return {
      codigo: p.codigo,
      nome: especialidadePorCodigo(p.codigo)?.nome ?? null,
      outras: lista
        .filter((e) => e.codigo !== p.codigo)
        .map((e) => especialidadePorCodigo(e.codigo)?.nome)
        .filter(Boolean) as string[],
    }
  }
  if (user.generalista) return { codigo: null, nome: 'Generalista', outras: [] }
  return { codigo: null, nome: user.specialty?.trim() || null, outras: [] }
}
