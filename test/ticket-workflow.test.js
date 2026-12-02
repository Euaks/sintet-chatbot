const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { AtendimentoStore } = require("../atendimento-web");
const {
  canReplyToTicket,
  createTicketWorkflow,
  formatAssignedTickets,
  formatTicketHistory,
  getTicketsAssignedToUser,
  getWhatsAppUserId,
  resolveTicketDepartment,
} = require("../ticket-workflow");

test("allows /r only from the ticket's department and assigned WhatsApp user", () => {
  const ticket = {
    status: "em processo",
    departamento: "filiacao@g.us",
    atendenteId: "attendant@c.us",
  };

  assert.equal(canReplyToTicket(ticket, "filiacao@g.us", "attendant@c.us"), true);
  assert.equal(canReplyToTicket(ticket, "financeiro@g.us", "attendant@c.us"), false);
  assert.equal(canReplyToTicket(ticket, "filiacao@g.us", "other@c.us"), false);
});

test("/meustickets selects assigned tickets by the same participant ID as /assumir", () => {
  const user = { id: "attendant@c.us" };
  const tickets = [
    {
      status: "em processo",
      departamento: "filiacao@g.us",
      atendenteId: user.id,
      protocolo: "111111",
      cliente: "Trabalhador",
      atendente: "Maria",
      inicio: new Date("2026-01-01T10:00:00Z"),
      necessidade: "Filiação",
    },
    { status: "em processo", departamento: "filiacao@g.us", atendenteId: "other@c.us", protocolo: "222222" },
    { status: "em processo", departamento: "financeiro@g.us", atendenteId: user.id, protocolo: "333333" },
    { status: "fechado", departamento: "filiacao@g.us", atendenteId: user.id, protocolo: "444444" },
  ];

  assert.equal(getWhatsAppUserId({ author: user.id, from: "filiacao@g.us" }), user.id);
  assert.equal(getWhatsAppUserId({ _data: { author: user.id } }), user.id);
  assert.deepEqual(
    getTicketsAssignedToUser(tickets, "filiacao@g.us", user.id).map((ticket) => ticket.protocolo),
    ["111111"]
  );
  const myTickets = getTicketsAssignedToUser(tickets, "filiacao@g.us", user.id);
  assert.match(formatAssignedTickets(myTickets), /#`111111`/);
  assert.match(formatAssignedTickets(myTickets), /Trabalhador/);
  assert.match(formatAssignedTickets([]), /não possui tickets pendentes/);
  assert.deepEqual(getTicketsAssignedToUser(tickets, "filiacao@g.us", ""), []);
});

test("formats the summary from protocol history without including ticket events", () => {
  const ticket = { contatoId: "worker@c.us", protocolo: "123456", mensagensCliente: [] };
  const store = {
    getMessages: (contactId, protocol) => {
      assert.equal(contactId, ticket.contatoId);
      assert.equal(protocol, ticket.protocolo);
      return [
        { origem: "trabalhador", texto: "Preciso atualizar meus dados." },
        { origem: "chatbot", texto: "Informe seu telefone." },
        { origem: "evento", texto: "Ticket criado." },
      ];
    },
  };

  assert.equal(
    formatTicketHistory(store, ticket),
    "1. Preciso atualizar meus dados.\n2. Informe seu telefone."
  );
});

test("uses general only as a configured fallback and never returns an empty destination", () => {
  assert.deepEqual(
    resolveTicketDepartment("financeiro", { financeiro: "", geral: "geral@g.us" }),
    { sector: "geral", groupId: "geral@g.us" }
  );
  assert.equal(resolveTicketDepartment("financeiro", { financeiro: "", geral: "" }), null);
  assert.equal(resolveTicketDepartment("financeiro", { financeiro: "not-a-group", geral: "" }), null);
});

test("does not mutate ticket, human mode, or history when notification fails", async () => {
  const contactId = "worker@c.us";
  const previousTicket = { protocolo: "111111", status: "fechado" };
  const ticket = { protocolo: "222222", status: "aberto", contatoId: contactId };
  const tickets = { [contactId]: previousTicket };
  const atendimentoHumano = {};
  const history = [{ texto: "Mensagem ainda sem protocolo", protocoloTicket: "" }];
  let persisted = false;

  await assert.rejects(
    createTicketWorkflow({
      contactId,
      ticket,
      tickets,
      atendimentoHumano,
      store: { createTicket: () => { persisted = true; } },
      notify: async () => { throw new Error("Grupo indisponível"); },
    }),
    /Grupo indisponível/
  );

  assert.equal(tickets[contactId], previousTicket);
  assert.equal(tickets[`${contactId}#111111`], undefined);
  assert.equal(tickets[`${contactId}#222222`], undefined);
  assert.equal(atendimentoHumano[contactId], undefined);
  assert.equal(history[0].protocoloTicket, "");
  assert.equal(persisted, false);
});

test("rolls back ticket and history state when persistence fails after notification", async () => {
  const contactId = "worker@c.us";
  const tickets = {};
  const atendimentoHumano = {};
  const store = Object.create(AtendimentoStore.prototype);
  store.tickets = tickets;
  store.conversations = {
    [contactId]: [{ origem: "trabalhador", texto: "Preciso de atendimento.", protocoloTicket: "" }],
  };
  store.save = () => { throw new Error("Disco indisponível"); };
  const ticket = {
    contatoId: contactId,
    protocolo: "654321",
    status: "aberto",
    eventos: [],
  };

  await assert.rejects(
    createTicketWorkflow({
      contactId,
      ticket,
      tickets,
      atendimentoHumano,
      store,
      notify: async () => {},
    }),
    /Disco indisponível/
  );

  assert.equal(tickets[contactId], undefined);
  assert.equal(atendimentoHumano[contactId], undefined);
  assert.equal(store.conversations[contactId][0].protocoloTicket, "");
  assert.equal(store.conversations[contactId].length, 1);
  assert.deepEqual(ticket.eventos, []);
  assert.equal(ticket.ultimaInteracao, undefined);
});

test("commits ticket and associates the existing conversation only after notification", async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sintet-ticket-workflow-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const contactId = "worker@c.us";
  const tickets = {};
  const atendimentoHumano = {};
  const store = Object.create(AtendimentoStore.prototype);
  store.tickets = tickets;
  store.conversations = {};
  store.filePath = path.join(directory, "atendimentos.json");
  store.addMessage(contactId, {
    origem: "trabalhador",
    texto: "Preciso de atendimento.",
  });
  const ticket = {
    contatoId: contactId,
    protocolo: "654321",
    status: "aberto",
    setor: "filiacao",
    departamento: "filiacao@g.us",
    necessidade: "Filiação",
    eventos: [],
  };
  let notified = false;

  await createTicketWorkflow({
    contactId,
    ticket,
    tickets,
    atendimentoHumano,
    store,
    notify: async (createdTicket) => {
      assert.equal(tickets[contactId], undefined);
      assert.equal(atendimentoHumano[contactId], undefined);
      assert.equal(createdTicket, ticket);
      notified = true;
    },
  });

  assert.equal(notified, true);
  assert.equal(tickets[contactId], ticket);
  assert.equal(atendimentoHumano[contactId], true);
  assert.equal(ticket.mensagensCliente, undefined);
  assert.equal(
    formatTicketHistory(store, ticket),
    "1. Preciso de atendimento."
  );
  assert.equal(store.getMessages(contactId, ticket.protocolo).length, 2);
});
