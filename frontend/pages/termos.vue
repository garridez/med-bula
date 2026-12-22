<script setup lang="ts">
// Termos de uso do med.bula: software de consultório e consulta pedida pelo bula.com.br.
// Ao mudar o conteúdo, mudar a versão.
definePageMeta({ layout: false })
const legal = useRuntimeConfig().public.legal as Record<string, string>
useHead({ title: 'Termos de uso · med.bula' })
</script>

<template>
  <PaginaLegal titulo="Termos de uso" versao="Versão de 21 de dezembro de 2026">
    <p>
      Estes termos valem para quem usa o med.bula: médicos e equipes no consultório, médicos da rede de atendimento do bula
      e pacientes que pedem consulta pelo bula.com.br. O tratamento de dados pessoais segue a
      <NuxtLink to="/privacidade">política de privacidade</NuxtLink>.
    </p>

    <h2>1. O que é o med.bula</h2>
    <p>
      O med.bula é um serviço de tecnologia operado por <span class="whitespace-nowrap">{{ legal.controladorNome }}</span>, CNPJ {{ legal.controladorCnpj }}. Ele
      oferece software de consultório e a plataforma por onde o paciente encontra, paga e conversa por vídeo com um médico.
      O med.bula não pratica ato médico: quem atende, examina, diagnostica e prescreve é sempre o médico, com o seu próprio
      CRM.
    </p>
    <p>
      Responsável técnico médico pela plataforma de telemedicina: Dr. Gustavo Felipe de Matos Neto, CRM/MG 49967
      (Resolução CFM 2.314/2022).
    </p>

    <h2>2. Não é atendimento de urgência</h2>
    <p>
      Em emergência, ligue 192 (SAMU) ou vá ao pronto-socorro mais próximo. Dor forte no peito, falta de ar, desmaio,
      sangramento que não para, fraqueza de um lado do corpo ou pensamentos de se machucar não devem esperar uma consulta
      a distância.
    </p>

    <h2>3. Para médicos e equipes</h2>
    <ul>
      <li>O médico responde pelo atendimento, pelo que registra no prontuário e pelo que prescreve, e mantém o CRM ativo.</li>
      <li>Receitas e documentos são assinados com o certificado ICP-Brasil do próprio médico.</li>
      <li>
        A inteligência artificial do med.bula só sugere. O texto da escuta, as sugestões para o prontuário e os alertas são
        revisados pelo médico, que decide o que entra.
      </li>
      <li>Quem liga a escuta da consulta presencial se compromete a avisar o paciente de que a conversa é transcrita.</li>
      <li>Login e senha são pessoais. A secretária usa o próprio acesso, sem ver o prontuário.</li>
      <li>
        Registro assinado não é editado nem apagado; correção entra como adendo. O prontuário fica guardado pelo prazo da lei,
        mesmo depois de cancelada a assinatura, e o médico pode pedir cópia a qualquer momento.
      </li>
      <li>Falta de pagamento da assinatura nunca bloqueia a leitura do prontuário.</li>
    </ul>

    <h2>4. Para médicos da rede de atendimento do bula</h2>
    <ul>
      <li>A entrada na rede depende de convite, de CRM conferido, de chave Pix no CPF do médico e de aprovação da equipe.</li>
      <li>O médico escolhe quando fica disponível e aceita só os pedidos que quiser. Quem aceita primeiro leva o pedido.</li>
      <li>O honorário de cada consulta é integralmente do médico e vai por Pix para a chave dele. A taxa de serviço é da plataforma, cobrada à parte do paciente.</li>
      <li>Depois de aceitar e de o paciente pagar, o médico entra na sala no prazo mostrado. Se não entrar, o pedido é devolvido ao paciente.</li>
      <li>A equipe pode pausar ou tirar da rede o médico que falte, que receba reclamação procedente ou que deixe de cumprir estes termos, sempre com o motivo registrado.</li>
    </ul>

    <h2>5. Para pacientes que pedem consulta pelo bula.com.br</h2>
    <ul>
      <li>A conta é de um adulto. Consulta de menor de 18 anos é pedida pelo responsável, como dependente.</li>
      <li>
        Antes de pagar, você vê o valor dividido em honorário do médico e taxa de serviço. O pagamento é por Pix e só é
        gerado depois que um médico aceita o pedido.
      </li>
      <li>O médico pode concluir que o seu caso precisa de avaliação presencial. Isso também faz parte do atendimento.</li>
      <li>Se o médico não entrar na sala no prazo, o valor é devolvido.</li>
      <li>
        Se o médico entrar e você não entrar no prazo, o valor fica retido enquanto a equipe confere o que houve e tenta
        remarcar com o mesmo médico. Se não der para remarcar, a equipe decide entre liberar o honorário ao médico ou
        devolver o Pix.
      </li>
      <li>A chamada não é gravada. Receitas e documentos assinados chegam por link.</li>
    </ul>

    <h2>6. Uso adequado</h2>
    <p>
      Não é permitido usar o med.bula para fraude, para se passar por outra pessoa, para enviar conteúdo ofensivo ou para
      tentar acessar dados de terceiros. Contas usadas assim podem ser suspensas.
    </p>

    <h2>7. Contato</h2>
    <p>
      Dúvidas, reclamações e pedidos sobre estes termos: <a :href="`mailto:${legal.encarregadoEmail}`">{{ legal.encarregadoEmail }}</a>.
    </p>

    <h2>8. Mudanças</h2>
    <p>
      Quando estes termos mudarem, a versão e a data no topo mudam. Mudança que afete o que você aceitou é avisada no
      sistema antes de valer.
    </p>
  </PaginaLegal>
</template>
