/**
 * Mensagens dos validadores em português.
 *
 * O frontend mostra `errors[0].message` direto na tela; sem isto o usuário
 * via "The fullName field must have at least 2 characters". As regras próprias
 * (CPF, telefone, CNPJ, UF, CRM, CEP em app/validators/campos.ts) já trazem a
 * mensagem delas e passam direto por aqui.
 */
import vine, { SimpleMessagesProvider } from '@vinejs/vine'

vine.messagesProvider = new SimpleMessagesProvider(
  {
    'required': 'Preencha {{ field }}.',
    'string': '{{ field }}: valor inválido.',
    'email': 'E-mail inválido.',
    'minLength': '{{ field }} precisa ter pelo menos {{ min }} caracteres.',
    'maxLength': '{{ field }} pode ter no máximo {{ max }} caracteres.',
    'fixedLength': '{{ field }} precisa ter {{ size }} caracteres.',
    'number': '{{ field }} precisa ser um número.',
    'min': '{{ field }} não pode ser menor que {{ min }}.',
    'max': '{{ field }} não pode ser maior que {{ max }}.',
    'positive': '{{ field }} precisa ser maior que zero.',
    'withoutDecimals': '{{ field }} precisa ser um número inteiro.',
    'range': '{{ field }} precisa estar entre {{ min }} e {{ max }}.',
    'enum': '{{ field }}: opção inválida.',
    'date': '{{ field }}: data inválida.',
    'boolean': '{{ field }}: valor inválido.',
    'regex': '{{ field }} está em formato inválido.',
    'array.minLength': 'Inclua pelo menos {{ min }} item em {{ field }}.',
  },
  {
    fullName: 'o nome',
    name: 'o nome',
    email: 'o e-mail',
    password: 'a senha',
    newPassword: 'a nova senha',
    currentPassword: 'a senha atual',
    birthDate: 'a data de nascimento',
    gender: 'o sexo',
    weightKg: 'o peso',
    heightCm: 'a altura',
    city: 'a cidade',
    address: 'o endereço',
    notes: 'as observações',
    doctorId: 'o médico',
    patientId: 'o paciente',
    insuranceId: 'o convênio',
    scheduledAt: 'a data e o horário',
    durationMinutes: 'a duração',
    reason: 'o motivo',
    price: 'o valor',
    copayAmount: 'o valor pago pelo paciente',
    consultationPrice: 'o preço da consulta',
    monthlyFee: 'a mensalidade',
    splitValue: 'o valor do split',
    specialty: 'a especialidade',
    daysOff: 'os dias de afastamento',
    cid: 'o CID',
    tuss: 'o código TUSS',
    hr: 'a frequência cardíaca',
    rr: 'a frequência respiratória',
    temp: 'a temperatura',
    spo2: 'a saturação',
    weight: 'o peso',
    height: 'a altura',
    bp: 'a pressão arterial',
    description: 'a descrição',
    priceCents: 'o preço',
    period: 'a cobrança',
    priceNote: 'a linha abaixo do preço',
    features: 'os itens do plano',
    sortOrder: 'a ordem',
    message: 'a mensagem',
  }
)
