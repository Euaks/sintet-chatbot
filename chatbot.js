// =====================================
// IMPORTAÇÕES
// =====================================
require("dotenv").config();

const qrcode = require("qrcode-terminal");
const { Client, MessageMedia, LocalAuth } = require("whatsapp-web.js");
const { AtendimentoStore, createAtendimentoServer } = require("./atendimento-web");
const {
  canReplyToTicket,
  canAssumeInDepartment,
  claimTicket,
  closeTicket,
  createTicketWorkflow,
  formatAssignedTickets,
  formatTicketHistory,
  getTicketsAssignedToUser,
  getWhatsAppUserId,
  isConfiguredWhatsAppGroup,
  isAssignedToWhatsAppUser,
  resolveTicketDepartment,
} = require("./ticket-workflow");

// =====================================
// VARIÁVEIS DE CONTROLE
// =====================================
const atendimentoHumano = {};
const tickets = {};
const option = {};;
const GROUP_ENVIRONMENT = {
  filiacao: "GRUPO_FILIACAO",
  cadastro: "GRUPO_CADASTRO",
  carteirinha: "GRUPO_CARTEIRINHA",
  clube: "GRUPO_CLUBE",
  hospedagem: "GRUPO_HOSPEDAGEM",
  juridico: "GRUPO_JURIDICO",
  palmas: "GRUPO_PALMAS",
  financeiro: "GRUPO_FINANCEIRO",
  comunicacao: "GRUPO_COMUNICACAO",
  geral: "GRUPO_GERAL",
};
const GRUPOS_ATENDIMENTO = Object.fromEntries(
  Object.entries(GROUP_ENVIRONMENT).map(([sector, variable]) => {
    const groupId = String(process.env[variable] || "").trim();
    return [sector, isConfiguredWhatsAppGroup(groupId) ? groupId : ""];
  })
);
const unconfiguredGroups = Object.entries(GROUP_ENVIRONMENT)
  .filter(([sector]) => !GRUPOS_ATENDIMENTO[sector])
  .map(([sector, variable]) => `${sector} (${variable})`);
if (unconfiguredGroups.length) {
  console.error(`⚠️ Grupos de atendimento sem configuração: ${unconfiguredGroups.join(", ")}`);
}
const invalidGroups = Object.entries(GROUP_ENVIRONMENT)
  .filter(([, variable]) => {
    const groupId = String(process.env[variable] || "").trim();
    return Boolean(groupId) && !isConfiguredWhatsAppGroup(groupId);
  })
  .map(([sector, variable]) => `${sector} (${variable})`);
if (invalidGroups.length) {
  console.error(`⚠️ IDs de grupo inválidos; esperado um endereço terminado em @g.us: ${invalidGroups.join(", ")}`);
}

const store = new AtendimentoStore(tickets);

function formatarDataMensagem(data) {
  return new Date(data || Date.now()).toLocaleString("pt-BR");
}

function montarResumoCliente(ticket) {
  return formatTicketHistory(store, ticket);
}

// =====================================
// CONFIGURAÇÃO DO CLIENTE
// =====================================
const puppeteerOptions = {
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
  ],
};
const configuredBrowserPath = String(process.env.PUPPETEER_EXECUTABLE_PATH || "").trim();
if (configuredBrowserPath) {
  puppeteerOptions.executablePath = configuredBrowserPath;
} else if (process.platform === "linux") {
  puppeteerOptions.executablePath = "/usr/bin/chromium-browser";
}

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: puppeteerOptions,
});

// =====================================
// QR CODE
// =====================================
client.on("qr", (qr) => {
  console.log("📲 Escaneie o QR Code abaixo:");
  qrcode.generate(qr, { small: true });
});

// =====================================
// WHATSAPP CONECTADO
// =====================================
client.on("ready", () => {
  console.log("✅ Tudo certo! WhatsApp conectado.");
});

client.on("message_create", (message) => {
  if (!message.fromMe || !message.to || message.to.endsWith("@g.us")) return;
  const text = String(message.body || "").trim();
  if (!text) return;

  try {
    const ticket = tickets[message.to];
    if (ticket?.atendente && text.startsWith(`*${ticket.atendente}*\n\n`)) return;
    const closedReply = ticket?.status === "fechado" && text.startsWith("✅ Seu atendimento foi encerrado.");

    store.addMessage(message.to, {
      id: message.id?._serialized,
      origem: "chatbot",
      texto: text,
      data: message.timestamp ? new Date(message.timestamp * 1000) : new Date(),
      protocoloTicket: closedReply ? ticket.protocolo : undefined,
    });
  } catch (error) {
    console.error("❌ Erro ao registrar mensagem enviada:", error);
  }
});

// =====================================
// DESCONEXÃO
// =====================================
client.on("disconnected", (reason) => {
  console.log("⚠️ Desconectado:", reason);
});

// =====================================
// INICIALIZA
// =====================================
client.initialize();

for (const [contactId, ticket] of Object.entries(tickets)) {
  if (ticket.status !== "fechado") atendimentoHumano[contactId] = true;
}

const dashboardServer = createAtendimentoServer({
  client,
  tickets,
  atendimentoHumano,
  store,
  groups: GRUPOS_ATENDIMENTO,
});
const dashboardPort = Number(process.env.PAINEL_PORTA) || 3000;
dashboardServer.on("error", (error) => {
  console.error("❌ Erro ao iniciar a central web:", error);
});
dashboardServer.listen(dashboardPort, "127.0.0.1", () => {
  console.log(`🖥️ Central de atendimento disponível em http://127.0.0.1:${dashboardPort}`);
});


function normalizeText(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// =====================================
// FUNÇÃO DE DELAY
// =====================================
const delay = (ms) => new Promise((res) => setTimeout(res, ms));
const mensagensEmProcessamento = new Set();

// Controle de estado por usuário
const estadoUsuarios = new Map();

function setEstado(user, estado) {
  estadoUsuarios.set(user, estado);
}

function getEstado(user) {
  return estadoUsuarios.get(user) || "menu";
}

// Mensagens reutilizáveis
function mensagemMenu() {
  return `*Atendimento*\n\n*1 - Filia-se*\n2 - Atualizar Dados\n3 - Carteirinha\n4 - Convite para Clube\n5 - Reservar Clube\n6 - Agendar Hospedagem\n7 - Atendimento Jurídico\n8 - Sintet Palmas\n9 - Financeiro\n10 - Comunicação\n11 - Atendimento Geral\n12 - Localização\n13 - Outros\n\nDigite o número da opção desejada.`;
}

function mensagemPerguntas() {
  return `*Perguntas frequentes:*\n\n1 - 📍 Localização\n2 - 🕒 Horário de atendimento\n3 - 📄 Serviços oferecidos\n4 - 📢 Notícias e eventos\n\nDigite o número da opção desejada.`;
}

function mensagemHumano() {
  return `*Envie*\n\n• Nome completo\n• CPF\n• Telefone\n\nLogo depois um atendente irá entrar em contato com você em breve.`;
}

function deveIrParaMenu(texto, estadoAtual) {
  return texto === "menu";
}

// =====================================
// BUSCANDO CONTATO 
// =====================================
const getContatoId = (msg) => {
  return msg.fromMe ? msg.to : msg.from;
};

// =====================================
// CRIANDO TICKET 
// =====================================
const createTicket = async (contatoId, msg, departamento) => {
  const destination = resolveTicketDepartment(departamento, GRUPOS_ATENDIMENTO);
  if (!destination) {
    await reportTicketCreationFailure(
      contatoId,
      "O atendimento humano está temporariamente indisponível porque nenhum grupo responsável está configurado."
    );
    return null;
  }

  const currentTicket = tickets[contatoId];
  if (currentTicket && currentTicket.status !== "fechado") {
    await reportTicketCreationFailure(contatoId, "Você já possui um atendimento humano em andamento.");
    return null;
  }

  const protocolo = Date.now().toString().slice(-6);
  let ticket;
  try {
    const contato = await msg.getContact();
    ticket = {
      protocolo,
      inicio: new Date(),
      status: "aberto",
      cliente: contato.pushname || "Não informado",
      necessidade: option[contatoId],
      departamento: destination.groupId,
      setor: destination.sector,
      contatoId,
      eventos: [],
    };
  } catch (error) {
    console.error("❌ Não foi possível preparar o ticket:", error);
    await reportTicketCreationFailure(
      contatoId,
      "Não foi possível preparar seu atendimento humano. O atendimento automático continua ativo."
    );
    return null;
  }

  const notification =
    `📩 *NOVO TICKET*\n\n` +
    `🎫 Protocolo: #\`${ticket.protocolo}\`\n` +
    `👤 Nome: ${ticket.cliente}\n` +
    `💬 Demanda: ${ticket.necessidade || "Atendimento geral"}\n\n` +
    `Para assumir:\n` +
    `Digite /assumir -número de protocolo-.\n\n` +
    `Para encerrar:\n` +
    `Digite /encerrar -número de protocolo-`;
  let notificationSent = false;
  try {
    await createTicketWorkflow({
      contactId: contatoId,
      ticket,
      tickets,
      atendimentoHumano,
      store,
      notify: async () => {
        await client.sendMessage(destination.groupId, notification);
        notificationSent = true;
      },
    });
  } catch (error) {
    console.error("❌ Não foi possível criar e encaminhar o ticket:", error);
    if (notificationSent) {
      try {
        await client.sendMessage(
          destination.groupId,
          `⚠️ O ticket #${protocolo} não foi registrado pela central. Não o assuma; a equipe técnica foi notificada.`
        );
      } catch (cancelError) {
        console.error("❌ Não foi possível avisar o grupo sobre a falha no registro:", cancelError);
      }
    }
    await reportTicketCreationFailure(
      contatoId,
      "Não foi possível encaminhar seu atendimento humano. O atendimento automático continua ativo."
    );
    return null;
  }

  console.log(`📞 Atendimento humano iniciado: ${contatoId}`);
  return ticket;
};

async function reportTicketCreationFailure(contactId, message) {
  try {
    await client.sendMessage(contactId, message);
  } catch (error) {
    console.error("❌ Não foi possível informar o trabalhador sobre a falha do ticket:", error);
  }
}


// =====================================
// BUSCANDO TICKET 
// =====================================
const getTicket = (protocolo) => {
  const entry = Object.entries(tickets).find(
    ([, ticket]) => String(ticket.protocolo) === String(protocolo)
  );
  return entry ? [entry[1].contatoId || entry[0], entry[1]] : undefined;
};

// =====================================
// FUNIL DE MENSAGENS (SOMENTE PRIVADO)
// =====================================
client.on("message", async (msg) => {
  try {

    const contatoId = getContatoId(msg);

    const textoMensagem = String(msg.body || "").trim();
    if (textoMensagem === "/r" || textoMensagem.startsWith("/r ")) {
      const partes = textoMensagem.split(/\s+/);
      const protocolo = partes[1];

      if (!protocolo) {
        await client.sendMessage(
          msg.from,
          "⚠️ Informe o protocolo.\nExemplo:\n/r 48392"
        );
        return;
      }

      const mensagem = partes.slice(2).join(" ");

      const resultado = getTicket(protocolo);

      if (!resultado) {
        await client.sendMessage(
          msg.from,
          `❌ Ticket #${protocolo} não encontrado.`
        );
        return;
      }

      const [contatoId, ticket] = resultado;

      if (ticket.status === "fechado") {
        await client.sendMessage(msg.from, `❌ O ticket #${protocolo} já foi finalizado.`);
        return;
      }
      const userId = getWhatsAppUserId(msg);
      if (ticket.departamento !== msg.from) {
        await client.sendMessage(msg.from, "❌ Responda este ticket somente pelo grupo do setor responsável.");
        return;
      }
      if (!canReplyToTicket(ticket, msg.from, userId)) {
        await client.sendMessage(msg.from, "❌ Somente o atendente responsável pode responder a este ticket.");
        return;
      }

      if (!mensagem || mensagem.trim() === "") {
        await client.sendMessage(
          msg.from,
          "⚠️ Digite a mensagem.\nExemplo:\n/r 48392 Olá!"
        );
        return;
      }

      const atendente = ticket.atendente || "Atendente";
      await client.sendMessage(ticket.contatoId, `*${atendente}*\n\n${mensagem}`);
      store.addMessage(ticket.contatoId, {
        origem: "atendente",
        remetente: atendente,
        texto: mensagem,
        protocoloTicket: ticket.protocolo,
      });

      return;
    }

    const gruposSuporte = Object.values(GRUPOS_ATENDIMENTO).filter(isConfiguredWhatsAppGroup);



    if (gruposSuporte.includes(msg.from)) {

      const grupoAtual = msg.from;
      console.log(grupoAtual);
      const textoGrupo = msg.body.trim();

      // COMANDO INTERNO PARA REATIVAÇÃO DO BOT APÓS ATENDIMENTO 
      if (textoGrupo.startsWith("/encerrar")) {

        const partes = textoGrupo.split(" ");
        const protocolo = partes[1];

        if (!protocolo) {
          await client.sendMessage(
            grupoAtual,
            "⚠️ Informe o protocolo.\nExemplo:\n/encerrar 48392"
          );
          return;
        }

        const resultado = getTicket(protocolo);

        if (!resultado) {
          await client.sendMessage(
            grupoAtual,
            `❌ Ticket #${protocolo} não encontrado.`
          );
          return;
        }

        const [contatoId, ticket] = resultado;

        if (ticket.departamento != grupoAtual) {
          await client.sendMessage(
            grupoAtual,
            `❌ Este ticket pertence a outro setor.`);
          return;
        }

        const encerradoPor = ticket.atendente || "";
        if (!isAssignedToWhatsAppUser(ticket, getWhatsAppUserId(msg))) {
          await client.sendMessage(
            grupoAtual,
            "❌ Somente o atendente responsável pode encerrar este ticket."
          );
          return;
        }
        delete atendimentoHumano[contatoId];
        closeTicket(ticket, encerradoPor);
        store.addEvent(ticket, "encerrado", `Atendimento encerrado por ${encerradoPor}.`, encerradoPor);

        await client.sendMessage(
          contatoId,
          `✅ Seu atendimento foi encerrado.\n\n` +
          `🤖 O atendimento automático foi reativado.`
        );

        await client.sendMessage(
          grupoAtual,
          `✅ Ticket #${protocolo} encerrado com sucesso.`
        );

        console.log(`✅ Ticket encerrado: ${protocolo}`);

        // COMANDO INTERNO PARA ASSUMIR UM TICKET ATENDIMENTO 
      } else if (textoGrupo.startsWith("/assumir")) {

        const partes = textoGrupo.split(" ");
        const protocolo = partes[1];

        if (!protocolo) {
          await client.sendMessage(
            grupoAtual,
            "⚠️ Informe o protocolo.\nExemplo:\n/assumir 48392"
          );
          return;
        }

        const resultado = getTicket(protocolo);

        if (!resultado) {
          await client.sendMessage(
            grupoAtual,
            `❌ Ticket #${protocolo} não encontrado.`
          );
          return;
        }

        const [contatoId, ticket] = resultado;

        if (ticket.departamento != grupoAtual) {
          await client.sendMessage(
            grupoAtual,
            `❌ Este ticket pertence a outro setor.`);
          return;
        }

        if (ticket.status === "em processo") {
          await client.sendMessage(
            grupoAtual,
            `❌ Ticket #${protocolo} já assumido.`
          );
          return;
        }

        if (ticket.status === "fechado") {
          await client.sendMessage(
            grupoAtual,
            `❌ Ticket #${protocolo} está finalizado; reabra-o pela central antes de assumir.`
          );
          return;
        }
        if (!canAssumeInDepartment(ticket, grupoAtual)) {
          await client.sendMessage(grupoAtual, `❌ Ticket #${protocolo} não está disponível para assumir.`);
          return;
        }
        const atendente = msg._data.notifyName || "Atendente";
        const atendenteId = getWhatsAppUserId(msg);
        if (!claimTicket(ticket, atendente, atendenteId)) {
          await client.sendMessage(grupoAtual, "❌ Não foi possível identificar quem está assumindo o ticket.");
          return;
        }
        const resumoCliente = montarResumoCliente(ticket);
        store.addEvent(ticket, "assumido", `Atendimento assumido por ${ticket.atendente}.`, ticket.atendente);

        await client.sendMessage(
          grupoAtual,
          `✅ Ticket #${protocolo} assumido por ${ticket.atendente}.`
        );

        await client.sendMessage(
          ticket.atendenteId,
          `📄 *RESUMO DO CLIENTE*\n\n` +
          `🎫 Protocolo: #${ticket.protocolo}\n` +
          `👤 Cliente: ${ticket.cliente}\n` +
          `📌 Demanda: ${ticket.necessidade}\n\n` +
          `📝 *Mensagens registradas antes da assunção:*\n${resumoCliente}`
        );

        // COMANDO INTERNO PARA LISTAGEM DOS TICKETS NÃO FECHADOS  
      } else if (textoGrupo.startsWith("/tickets")) {

        const ticketsAbertos = Object.entries(tickets)
          .filter(([_, ticket]) => ticket.departamento == grupoAtual && ticket.status === "aberto");

        const ticketsEmProcesso = Object.entries(tickets)
          .filter(([_, ticket]) => ticket.departamento == grupoAtual && ticket.status === "em processo");

        if (ticketsAbertos.length === 0 && ticketsEmProcesso.length === 0) {

          await client.sendMessage(
            grupoAtual,
            "☑️ Nenhum ticket disponível."
          );

          return;
        }

        let mensagem = "";

        if (ticketsAbertos.length > 0) {
          mensagem += "📋 *TICKETS EM ABERTO*\n\n";

          for (const [contatoId, ticket] of ticketsAbertos) {

            mensagem +=
              `🎫 Protocolo: #\`${ticket.protocolo}\`\n` +
              `👤 Cliente: ${ticket.cliente}\n` +
              `📅 Abertura: ${ticket.inicio.toLocaleString("pt-BR")}\n` +
              `📌 Demanda: ${ticket.necessidade}\n\n`;
          }
        }

        if (ticketsEmProcesso.length > 0) {
          mensagem += "📋 *TICKETS EM ANDAMENTO*\n\n";

          for (const [contatoId, ticket] of ticketsEmProcesso) {

            mensagem +=
              `🎫 Protocolo: #\`${ticket.protocolo}\`\n` +
              `👤 Cliente: ${ticket.cliente}\n` +
              `🙋 Atendente: ${ticket.atendente}\n` +
              `📅 Abertura: ${ticket.inicio.toLocaleString("pt-BR")}\n` +
              `📌 Demanda: ${ticket.necessidade}\n\n`;
          }
        }

        await client.sendMessage(
          grupoAtual,
          mensagem
        );

        return;
      } else if (textoGrupo.startsWith("/meustickets")) {

        const seusTickets = getTicketsAssignedToUser(
          Object.values(tickets),
          grupoAtual,
          getWhatsAppUserId(msg)
        );
        await client.sendMessage(grupoAtual, formatAssignedTickets(seusTickets));

        return;
      } else if (textoGrupo.startsWith("/")) {

        await client.sendMessage(
          grupoAtual,
          `❌*COMANDO INVÁLIDO*\n\n` +
          `📋 *LISTAS DE COMANDOS*\n` +
          `/tickets: usado para listar todos os tickets não finalizados\n` +
          `/meustickets: usado para listar seus tickets em andamento\n` +
          `/assumir: usado para assumir um ticket\n` +
          `/encerrar: usado para encerrar o atendimento de um ticket`
        );
      }

      return;
    }

    if (!msg.fromMe && msg.from && !msg.from.endsWith("@g.us")) {
      const receivedText = String(msg.body || "").trim() || `[Mensagem de ${msg.type || "mídia"}]`;
      store.addMessage(contatoId, {
        id: msg.id?._serialized,
        origem: "trabalhador",
        texto: receivedText,
        data: msg.timestamp ? new Date(msg.timestamp * 1000) : new Date(),
      });
    }

    // VERIFICA A VARIÁVEL DE CONTROLE
    if (atendimentoHumano[contatoId]) {

      const ticket = tickets[contatoId];

      if (ticket?.atendenteId && !String(ticket.atendenteId).startsWith("web:")) {
        await client.sendMessage(
          ticket.atendenteId,

          `📩 NOVA MENSAGEM\n\n` +
          `🎫 Ticket: ${ticket.protocolo}\n` +
          `👤 Cliente: ${ticket.cliente}\n\n` +
          `${msg.body}`
        );
      }
      return;
    }

    if (msg.fromMe) return;
    // ❌ IGNORA QUALQUER COISA QUE NÃO SEJA CONVERSA PRIVADA

    if (!msg.from || msg.from.endsWith("@g.us")) return;

    const textoOriginal = msg.body ? msg.body.trim() : "";
    const texto = normalizeText(textoOriginal).toLowerCase();

    if (!texto) return;

    const mensagemId = msg.id?._serialized || `${msg.from}-${msg.timestamp}-${texto}`;

    if (mensagensEmProcessamento.has(mensagemId)) return;
    mensagensEmProcessamento.add(mensagemId);
    // limpeza automática caso algo falhe (evita crescimento de memória)
    setTimeout(() => mensagensEmProcessamento.delete(mensagemId), 10000);

    try {
      // typing helper
      const typing = async () => {
        await delay(1200);
        try {
          const chat = await msg.getChat();
          await chat.sendStateTyping();
        } catch (e) {
          // ignora - bug conhecido do whatsapp-web.js no momento
        }
        await delay(800);
      };

      const estadoAtual = getEstado(msg.from);

      // comando universal para voltar ao menu
      if (deveIrParaMenu(texto, estadoAtual)) {
        await typing();
        await client.sendMessage(msg.from, mensagemMenu());
        setEstado(msg.from, "aguardando_opcao");
        return;
      }

      // Se estivermos aguardando escolha no menu principal (agora com os serviços já inclusos)
      if (estadoAtual === "aguardando_opcao") {
        if (["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"].includes(texto)) {
          await typing();
          switch (texto) {
            case "1":
              await client.sendMessage(msg.from, `*FILIE-SE*\n\nPara realizar sua filiação ao SINTET, envie:\n\n• Nome completo\n• CPF\n• Telefone\n• Cidade\n\nNossa equipe irá continuar seu atendimento.`);
              option[contatoId] = "Filiação";
              await createTicket(contatoId, msg, "filiacao");
              break;
            case "2":
              await client.sendMessage(msg.from, `*ATUALIZAÇÃO DE DADOS*\n\nEnvie os dados que deseja atualizar.\n\nInforme:\n• Nome completo\n• Telefone\n• CPF\n• E-mail`);
              option[contatoId] = "Atualizar dados";
              await createTicket(contatoId, msg, "cadastro");
              break;
            case "3":
              await client.sendMessage(msg.from, `*CARTEIRINHA*\n\nPara solicitar sua carteirinha, envie:\n\n• Nome completo\n• Telefone\n• CPF\n• Foto`);
              option[contatoId] = "Carteirinha";
              await createTicket(contatoId, msg, "carteirinha");
              break;
            case "4":
              await client.sendMessage(msg.from, `🎫 *CONVITE PARA CLUBE*\n\nInforme:\n\n• Nome completo\n• Telefone\n• Quantidade de convidados\n• Data desejada`);
              option[contatoId] = "Convite para clube";
              await createTicket(contatoId, msg, "clube");
              break;
            case "5":
              await client.sendMessage(msg.from, `🏖️ *RESERVAR CLUBE*\n\nPara realizar uma reserva, envie:\n\n• Nome completo\n• Telefone\n• Data desejada\n• Quantidade de pessoas`);
              option[contatoId] = "Reservar clube";
              await createTicket(contatoId, msg, "clube");
              break;
            case "6":
              await client.sendMessage(msg.from, `🏨 *AGENDAR HOSPEDAGEM*\n\nEnvie as seguintes informações:\n\n• Nome completo\n• Telefone\n• Data de entrada\n• Data de saída\n• Quantidade de hóspedes`);
              option[contatoId] = "Agendar hospedagem";
              await createTicket(contatoId, msg, "hospedagem");
              break;
            case "7":
              await client.sendMessage(msg.from, `📚 *ATENDIMENTO JURÍDICO*\n\nEnvie as seguintes informações:\n\n• Nome completo\n• CPF\n• Telefone\n• Cidade\n• Assunto do atendimento`);
              option[contatoId] = "Atendimento jurídico";
              await createTicket(contatoId, msg, "juridico");
              break;
            case "8":
              await client.sendMessage(msg.from, `🏨 *SINTET PALMAS*\n\nEnvie as seguintes informações:\n\n• Nome completo\n• CPF\n• Telefone\n• Assunto do atendimento`);
              option[contatoId] = "Atendimento geral";
              await createTicket(contatoId, msg, "palmas");
              break;
            case "9":
              await client.sendMessage(msg.from, `💰 *FINANCEIRO*\n\nEnvie as seguintes informações:\n\n• Nome completo\n• CPF\n• Telefone\n• Assunto do atendimento`);
              option[contatoId] = "Atendimento financeiro";
              await createTicket(contatoId, msg, "financeiro");
              break;
            case "10":
              await client.sendMessage(msg.from, `📢 *COMUNICAÇÃO*\n\nEnvie as seguintes informações:\n\n• Nome completo\n• CPF\n• Telefone\n• Assunto do atendimento`);
              option[contatoId] = "Atendimento geral";
              await createTicket(contatoId, msg, "comunicacao");
              break;
            case "11":
              await client.sendMessage(msg.from, mensagemHumano());
              option[contatoId] = "Atendimento geral";
              await createTicket(contatoId, msg, "geral");
              break;
          }
          return;
        }

        if (texto === "12") {
          await typing();
          await client.sendMessage(msg.from, mensagemPerguntas());
          setEstado(msg.from, "perguntas");
          return;
        }

        if (texto === "13") {
          await typing();
          await client.sendMessage(msg.from, mensagemHumano());
          option[contatoId] = "Atendimento geral";
          await createTicket(contatoId, msg, "geral");
          return;
        }

        // inválido na escolha principal
        await typing();
        await client.sendMessage(msg.from, `Opção inválida. Digite um número de 1 a 13, ou 'menu' para ver as opções.`);
        return;
      }

      // MODO PERGUNTAS: apenas quando estado === 'perguntas'
      if (estadoAtual === "perguntas") {
        // aceitar apenas 1..4 dentro desse modo
        if (["1", "2", "3", "4"].includes(texto)) {
          await typing();
          switch (texto) {
            case "1":
              await client.sendMessage(msg.from, `📍 *Localização*  \n\nhttps://maps.app.goo.gl/rvvG9aJXn4LU8Akp8?g_st=aw\n\n📞 Telefone: (63) 3213-2161\n\nDigite 'menu' para voltar ao menu.`);
              break;
            case "2":
              await client.sendMessage(msg.from, `🕒 *Horário de atendimento*\n\nSegunda a sexta-feira:\n08:00 às 12:00\n14:00 às 18:00\n\n❌ Sábados, domingos e feriados: fechado\n\nDigite 'menu' para voltar ao menu.`);
              break;
            case "3":
              await client.sendMessage(msg.from, `📄 *Serviços oferecidos*\n\nO SINTET atua na defesa dos trabalhadores da educação, oferecendo:\n\n• Atendimento jurídico (trabalhista e previdenciário)\n• Assessoria sindical\n• Apoio aos profissionais da educação\n• Formação e capacitação\n• Convênios e benefícios para filiados\n\nDigite 'menu' para voltar ao menu.`);
              break;
            case "4":
              await client.sendMessage(msg.from, `📢 *Notícias e eventos*\n\nAcompanhe as últimas notícias, comunicados e eventos do SINTET:\n\n🌐 Site oficial:\nhttps://www.sintet.org.br\n\n📌 Lá você encontra:\n• Notícias atualizadas\n• Informações sobre greves e assembleias\n• Comunicados importantes\n\nDigite 'menu' para voltar ao menu.`);
              break;
          }
          return;
        }

        // permitir voltar ao menu
        if (texto === "menu" || texto === "ajuda" || texto === "oi" || texto === "ola" || texto === "olá") {
          await typing();
          await client.sendMessage(msg.from, mensagemMenu());
          setEstado(msg.from, "aguardando_opcao");
          return;
        }

        // qualquer outra coisa não é válida aqui
        await typing();
        await client.sendMessage(msg.from, `Digite uma opção de 1 a 4 (ou 'menu' para voltar).`);
        return;
      }

      // Estado default: mostrar menu
      await typing();
      await client.sendMessage(msg.from, mensagemMenu());
      setEstado(msg.from, "aguardando_opcao");
    } finally {
      mensagensEmProcessamento.delete(mensagemId);
    }

  } catch (error) {
    console.error("❌ Erro no processamento da mensagem:", error);
  }
});
