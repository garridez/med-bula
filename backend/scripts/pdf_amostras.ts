// @ts-nocheck
/**
 * Gera os PDFs de amostra (receita, pedido de exames, atestado) com o
 * PdfService, para comparar o desenho antes e depois de uma mudança.
 *   npx tsx scripts/pdf_amostras.ts <pasta>
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { DateTime } from 'luxon'
import PdfService from '#services/pdf_service'

const pasta = process.argv[2] || '/tmp/pdf'
mkdirSync(pasta, { recursive: true })
const quando = DateTime.fromISO('2026-12-23T14:35:00-03:00')
const paciente = { fullName: 'Lúcia Prado Neves', cpf: '52998224725', birthDate: '1980-03-12', address: 'Rua das Flores, 120', city: 'Conselheiro Lafaiete', state: 'MG', zipcode: '36400000' }
const bebe = { fullName: 'João Pedro Lima', cpf: null, birthDate: '2026-05-02', address: null, city: null, state: null, zipcode: null }
const medico = { fullName: 'Dra. Renata Contingência', crm: '123456', crmUf: 'mg', specialty: 'Clínica médica', address: 'Av. Brasil, 500 - Conselheiro Lafaiete/MG', phone: '31988771100' }
const clinica = { name: 'Consultório Contingência', address: 'Av. Brasil, 500 - Conselheiro Lafaiete/MG', cnpj: '23681861000188', phone: '3137210000' }
const itens = [
  { medicationTitle: 'Paracetamol 750 mg', activeIngredient: 'paracetamol', laboratoryName: 'EMS', category: 'Genérico', posology: 'Tomar 1 comprimido de 6 em 6 horas, se dor ou febre.', usageType: 'comprimidos', usageQuantity: 20, notes: 'Não ultrapassar 4 g por dia.' },
  { freeText: 'Soro fisiológico 0,9%\nLavar as narinas 3 vezes ao dia', usageType: 'embalagens', usageQuantity: 1 },
  { medicationTitle: 'Losartana potássica 50 mg', activeIngredient: 'losartana potássica', dose: '1 comprimido', frequency: 'pela manhã', duration: 'uso contínuo', usageType: 'uso_continuo' },
]
const exames = [{ name: 'Hemograma completo', tuss: '40304361' }, { name: 'Glicemia de jejum', tuss: '40302040', notes: 'Jejum de 8 horas' }, { name: 'TSH' }]
const casos = [
  ['receita', 'prescription', { items: itens }, paciente, 'https://med.bula.com.br/r/abc123'],
  ['receita_sem_qr', 'prescription', { items: itens.slice(0, 1) }, bebe, undefined],
  ['receita_longa', 'prescription', { items: Array.from({ length: 9 }, (_, i) => ({ ...itens[i % 3], medicationTitle: itens[i % 3].medicationTitle ? `${itens[i % 3].medicationTitle} (${i + 1})` : undefined })) }, paciente, 'https://med.bula.com.br/r/x'],
  ['exames', 'exam_request', { items: exames }, paciente, 'https://med.bula.com.br/r/def456'],
  ['atestado', 'medical_certificate', { reason: 'Gripe', daysOff: 3, cid: 'J11', notes: 'Repouso.' }, paciente, 'https://med.bula.com.br/r/ghi789'],
  ['atestado_sem_dias', 'medical_certificate', { reason: '', daysOff: 0 }, bebe, undefined],
]
const svc = new PdfService()
for (const [nome, type, payload, pac, url] of casos) {
  const buf = await svc.generate({ document: { type, payload, createdAt: quando }, patient: pac, doctor: medico, clinic: clinica, publicUrl: url })
  writeFileSync(`${pasta}/${nome}.pdf`, buf)
}
console.log(`${casos.length} PDFs em ${pasta}`)
