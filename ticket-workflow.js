function isAssignedToAttendant(ticket, attendant) {
  return ticket.status === "em processo" && Boolean(attendant) && ticket.atendente === attendant;
}

function isAssignedToWhatsAppUser(ticket, userId) {
  return ticket.status === "em processo" && Boolean(userId) && ticket.atendenteId === userId;
}

function getWhatsAppUserId(message) {
  return message?.author || message?._data?.author || "";
}

function canReplyToTicket(ticket, department, userId) {
  return ticket.departamento === department && isAssignedToWhatsAppUser(ticket, userId);
}

function getTicketsAssignedToUser(tickets, department, userId) {
  if (!userId) return [];
  return Object.values(tickets).filter((ticket) =>
    ticket.status === "em processo" &&
    ticket.departamento === department &&
    ticket.atendenteId === userId
  );
}

function formatAssignedTickets(tickets) {
  if (!tickets.length) return "☑️ Você não possui tickets pendentes.";
  const entries = tickets.map((ticket) =>
    [
      `🎫 Protocolo: #\`${ticket.protocolo}\``,
      `👤 Cliente: ${ticket.cliente}`,
      `🙋 Atendente: ${ticket.atendente}`,
      `📅 Abertura: ${new Date(ticket.inicio).toLocaleString("pt-BR")}`,
      `📌 Demanda: ${ticket.necessidade}`,
    ].join("\n")
  );
  return `📋 *SEUS TICKETS*\n\n${entries.join("\n\n")}`;
}

function formatTicketHistory(store, ticket) {
  const messages = store.getMessages(ticket.contatoId, ticket.protocolo)
    .filter((message) => message.origem !== "evento" && message.origem !== "sistema");
  if (!messages.length) {
    return "Nenhuma informação adicional foi registrada até o momento.";
  }
  return messages.map((message, index) => `${index + 1}. ${message.texto}`).join("\n");
}

function resolveTicketDepartment(department, groups) {
  const requestedGroup = groups[department];
  const sector = isConfiguredWhatsAppGroup(requestedGroup) ? department : "geral";
  const groupId = typeof groups[sector] === "string" ? groups[sector].trim() : "";
  return isConfiguredWhatsAppGroup(groupId) ? { sector, groupId } : null;
}

function isConfiguredWhatsAppGroup(groupId) {
  return typeof groupId === "string" && /^[^\s@]+@g\.us$/i.test(groupId.trim());
}

async function createTicketWorkflow({
  contactId,
  ticket,
  tickets,
  atendimentoHumano,
  store,
  notify,
}) {
  const existingTicket = tickets[contactId];
  if (existingTicket && existingTicket.status !== "fechado") {
    throw new Error("Já existe um atendimento em andamento para este trabalhador.");
  }

  await notify(ticket);
  store.createTicket(ticket);
  atendimentoHumano[contactId] = true;
  return ticket;
}

function canAssumeInDepartment(ticket, department) {
  return ticket.status === "aberto" && ticket.departamento === department;
}

function claimTicket(ticket, attendant, attendantId) {
  if (!attendant || !attendantId || ticket.status !== "aberto") return false;
  ticket.status = "em processo";
  ticket.atendente = attendant;
  ticket.atendenteId = attendantId;
  return true;
}

function transferTicket(ticket, sector, department) {
  ticket.setor = sector;
  ticket.departamento = department;
  ticket.status = "aberto";
  delete ticket.atendente;
  delete ticket.atendenteId;
}

function closeTicket(ticket, attendant, closedAt = new Date()) {
  ticket.status = "fechado";
  ticket.fechadoEm = closedAt;
  ticket.encerradoPor = attendant;
  delete ticket.atendente;
  delete ticket.atendenteId;
}

module.exports = {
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
  isAssignedToAttendant,
  isAssignedToWhatsAppUser,
  resolveTicketDepartment,
  transferTicket,
};
