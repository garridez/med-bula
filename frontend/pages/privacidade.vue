<script setup lang="ts">
// Política de privacidade do med.bula (consultório e consulta pelo bula.com.br).
// Ao mudar o conteúdo, mudar a versão e avisar quem já usa (seção "Mudanças").
definePageMeta({ layout: false })
const legal = useRuntimeConfig().public.legal as Record<string, string>
useHead({ title: 'Política de privacidade · med.bula' })
</script>

<template>
  <PaginaLegal titulo="Política de privacidade" versao="Versão de 21 de dezembro de 2026">
    <p>
      Esta política explica quais dados pessoais o med.bula trata, para quê, com quem compartilha, por quanto tempo guarda e
      como você exerce os seus direitos pela Lei Geral de Proteção de Dados (LGPD, Lei 13.709/2018).
    </p>

    <h2>1. Quem somos</h2>
    <p>
      O med.bula é um software de consultório (agenda, prontuário, receitas e documentos) e a plataforma das consultas por
      vídeo que o paciente pede pelo bula.com.br. Ele é operado por <span class="whitespace-nowrap">{{ legal.controladorNome }}</span>, CNPJ
      {{ legal.controladorCnpj }}, com sede em {{ legal.controladorCidade }}.
    </p>
    <p>
      Encarregado pelo tratamento de dados (DPO): {{ legal.encarregadoNome }}, pelo e-mail
      <a :href="`mailto:${legal.encarregadoEmail}`">{{ legal.encarregadoEmail }}</a>.
    </p>

    <h2>2. Dois papéis diferentes</h2>
    <h3>No consultório</h3>
    <p>
      Quando um médico ou uma clínica usa o med.bula para atender os próprios pacientes, é o médico ou a clínica quem decide
      sobre os dados dos pacientes e do prontuário (controlador). O med.bula trata esses dados apenas para prestar o
      serviço, conforme as instruções do médico ou da clínica (operador). Pedidos de acesso, cópia ou correção do prontuário
      devem ser feitos ao médico ou à clínica que atendeu.
    </p>
    <h3>Na consulta pedida pelo bula.com.br</h3>
    <p>
      Quando você pede uma consulta por vídeo pelo bula.com.br, <span class="whitespace-nowrap">{{ legal.controladorNome }}</span> é a controladora dos dados do
      seu cadastro, do pedido e do pagamento. O médico que aceitar o seu pedido é o responsável pelo atendimento e pelo
      prontuário que ele registrar. O bula.com.br não vê o conteúdo clínico: recebe apenas a situação do agendamento.
    </p>

    <h2>3. Quais dados tratamos</h2>
    <h3>De quem pede uma consulta</h3>
    <ul>
      <li>Cadastro: nome, CPF, data de nascimento, sexo, celular e, quando a consulta é para um filho ou dependente, os dados dele. A conta é sempre de um adulto.</li>
      <li>Pedido: o que você conta sobre o que sente e as fotos que enviar.</li>
      <li>Pagamento: nome e CPF de quem paga, valor, data e o identificador do Pix.</li>
      <li>Consulta por vídeo: horários de entrada e saída da sala e a qualidade da conexão. A chamada não é gravada.</li>
      <li>Os termos que você aceitou, com a versão e a data.</li>
    </ul>
    <h3>Do prontuário</h3>
    <ul>
      <li>O que o médico registra no atendimento: queixa, exame, avaliação, plano, receitas, atestados, pedidos de exame e documentos assinados.</li>
      <li>
        Quando o médico liga a escuta por inteligência artificial, o áudio da consulta é transformado em texto para ajudar a
        preencher o prontuário. O áudio não é guardado, e o médico revisa o texto antes de usar.
      </li>
      <li>
        A escuta também pode sugerir ao médico assuntos pessoais que o paciente contou (como time ou passatempo), para ele
        retomar a conversa numa próxima consulta. Nada é guardado sem o médico aceitar, só ele vê, e o paciente pode pedir
        que sejam apagados. Assuntos de saúde, religião, política, vida sexual e dinheiro não são aceitos nessa anotação.
      </li>
    </ul>
    <h3>Dos médicos e da equipe</h3>
    <ul>
      <li>Nome, CPF, CRM, especialidades, celular, e-mail e, para quem atende pela rede do bula, a chave Pix e as áreas de atendimento.</li>
      <li>A assinatura digital é feita pelo certificado ICP-Brasil do próprio médico (VIDaaS). O med.bula não guarda o certificado.</li>
    </ul>
    <h3>De uso do sistema</h3>
    <ul>
      <li>Endereço IP, data e hora de acesso e as ações administrativas, para segurança e para cumprir o Marco Civil da Internet.</li>
    </ul>

    <h2>4. Para que usamos os dados</h2>
    <table>
      <thead>
        <tr><th>Finalidade</th><th>Base na LGPD</th></tr>
      </thead>
      <tbody>
        <tr><td>Fazer o atendimento, registrar o prontuário e emitir receitas e documentos</td><td>Tutela da saúde por profissional de saúde (art. 11, II, f)</td></tr>
        <tr><td>Guardar o prontuário pelo prazo da lei</td><td>Cumprimento de obrigação legal (art. 11, II, a; Lei 13.787/2018)</td></tr>
        <tr><td>Encaminhar o pedido à área médica certa, com leitura do relato por inteligência artificial sem nome nem contatos</td><td>Tutela da saúde (art. 11, II, f)</td></tr>
        <tr><td>Cobrar a consulta, repassar o honorário ao médico e devolver valores</td><td>Execução de contrato (art. 7º, V) e obrigação legal</td></tr>
        <tr><td>Avisar por WhatsApp sobre o pedido, a sala de vídeo e os documentos</td><td>Execução de contrato (art. 7º, V)</td></tr>
        <tr><td>Conferir o CRM do médico e manter a rede com médicos verificados</td><td>Legítimo interesse e proteção da saúde (arts. 7º, IX, e 11, II, f)</td></tr>
        <tr><td>Segurança, prevenção a fraude e guarda dos registros de acesso</td><td>Obrigação legal e exercício regular de direitos (arts. 7º, II e VI)</td></tr>
      </tbody>
    </table>
    <p>Não vendemos dados pessoais e não usamos dados de saúde para publicidade.</p>

    <h2>5. Com quem compartilhamos</h2>
    <p>Somente com quem precisa deles para o serviço funcionar:</p>
    <ul>
      <li>O médico que atende o seu pedido.</li>
      <li>Amazon Web Services: hospedagem do sistema, do banco de dados e dos arquivos, com dados cifrados.</li>
      <li>Cloudflare: entrega das páginas e servidor que liga a chamada de vídeo quando a rede bloqueia a ligação direta.</li>
      <li>OpenAI: inteligência artificial da triagem do pedido, da escuta da consulta e das sugestões ao médico.</li>
      <li>Meta (WhatsApp): mensagens de aviso e códigos de acesso.</li>
      <li>Efí: pagamentos e repasses por Pix.</li>
      <li>Valid (VIDaaS): assinatura digital dos documentos.</li>
      <li>Anvisa (SNCR) e Conselho Federal de Medicina: numeração de receitas controladas e conferência do CRM.</li>
      <li>Autoridades, quando a lei ou uma ordem judicial exigir.</li>
    </ul>
    <p>
      Amazon Web Services e OpenAI processam os dados nos Estados Unidos. Essa transferência acontece para prestar o
      serviço que você contratou, nos termos do art. 33 da LGPD.
    </p>

    <h2>6. Por quanto tempo guardamos</h2>
    <table>
      <thead>
        <tr><th>Dado</th><th>Prazo</th></tr>
      </thead>
      <tbody>
        <tr><td>Prontuário e documentos assinados</td><td>No mínimo 20 anos a partir do último registro (Lei 13.787/2018)</td></tr>
        <tr><td>Relato e fotos de pedido que terminou sem atendimento</td><td>Apagados 30 dias depois de encerrado o pedido</td></tr>
        <tr><td>Áudio da escuta da consulta</td><td>Não é guardado</td></tr>
        <tr><td>Sugestão de assunto pessoal que o médico não aceitou</td><td>Apagada em até 30 dias</td></tr>
        <tr><td>Registros de acesso</td><td>6 meses (Marco Civil da Internet)</td></tr>
        <tr><td>Dados de pagamento</td><td>Pelo prazo das leis fiscais</td></tr>
      </tbody>
    </table>

    <h2>7. Seus direitos</h2>
    <p>
      Você pode pedir confirmação de que tratamos seus dados, acesso, correção, informação sobre com quem compartilhamos,
      e eliminação ou portabilidade quando a lei permitir (art. 18 da LGPD). O prontuário não pode ser apagado antes do
      prazo legal; correções entram como adendo.
    </p>
    <p>
      Peça pelo e-mail <a :href="`mailto:${legal.encarregadoEmail}`">{{ legal.encarregadoEmail }}</a>. Para o prontuário do
      consultório, o pedido vai ao médico ou à clínica que atendeu, e nós ajudamos a cumprir. Respondemos o acesso em até 15
      dias. Você também pode reclamar à Autoridade Nacional de Proteção de Dados (ANPD).
    </p>

    <h2>8. Segurança</h2>
    <ul>
      <li>Conexão cifrada em todo o sistema e banco de dados e arquivos cifrados.</li>
      <li>Acesso por função: a secretária não abre o prontuário, e cada clínica vê só os próprios pacientes.</li>
      <li>Registro assinado não pode ser editado nem apagado; correção é adendo.</li>
      <li>As ações administrativas ficam registradas.</li>
    </ul>

    <h2>9. Crianças e adolescentes</h2>
    <p>
      A conta é sempre de um adulto. Consulta de menor de 18 anos é pedida pelo responsável, que cadastra o menor como
      dependente, no melhor interesse da criança ou do adolescente (art. 14 da LGPD).
    </p>

    <h2>10. Armazenamento no navegador</h2>
    <p>
      O med.bula guarda no seu navegador apenas o necessário para manter você conectado e para retomar uma chamada de vídeo
      que caiu. Não usamos cookies de publicidade nem de rastreamento.
    </p>

    <h2>11. Mudanças nesta política</h2>
    <p>
      Quando esta política mudar, a versão e a data no topo mudam. Mudança que afete o que você aceitou é avisada no sistema
      antes de valer.
    </p>
  </PaginaLegal>
</template>
